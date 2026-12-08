const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'game-config.json'), 'utf8'));
const SHOT_TIMEOUT_MS = 20000;

// --- HTTP static file server ---
const STATIC_DIR = path.join(__dirname, '..', 'client');
const MATTER_SCRIPT = path.join(path.dirname(require.resolve('matter-js')), 'matter.min.js');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wav': 'audio/wav' };

const httpServer = http.createServer((req, res) => {
    let urlPath = req.url.split('?')[0];
    if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        return res.end('Method Not Allowed');
    }

    const clientPath = path.resolve(STATIC_DIR, '.' + urlPath);
    if (!clientPath.startsWith(STATIC_DIR + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
    }

    const filePath = urlPath === '/assets/matter.min.js' ? MATTER_SCRIPT : clientPath;
    fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); return res.end('Not Found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
        res.end(req.method === 'HEAD' ? undefined : data);
    });
});

// --- WebSocket server ---
const wss = new WebSocket.Server({ server: httpServer, path: '/ws/', maxPayload: 8192 });

let waitingPlayer = null;
const rooms = new Map();
let roomIdCounter = 0;

function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function broadcast(room, data) { room.players.forEach(p => send(p, data)); }
function getRoom(ws) { return ws.playerData?.roomId ? rooms.get(ws.playerData.roomId) : null; }
function opponent(room, ws) { return room.players.find(p => p !== ws); }

wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.playerData = null;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw) => {
        let data;
        try { data = JSON.parse(raw.toString()); } catch { return; }
        handleMessage(ws, data);
    });
    ws.on('close', () => handleDisconnect(ws));
});

// Heartbeat
setInterval(() => {
    wss.clients.forEach(ws => {
        if (!ws.isAlive) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

function handleMessage(ws, data) {
    const handlers = {
        login: handleLogin, find_game: handleFindGame, cancel_find: handleCancelFind,
        shot: handleShot, stones_stopped: handleStonesStopped,
        chat_message: handleChat, move_stone: handleMoveStone,
        pause: handlePause, unpause: handleUnpause,
        restart_request: handleRestartRequest, restart_accept: handleRestartAccept, restart_decline: handleRestartDecline,
        leave_game: handleLeaveGame
    };
    if (typeof data?.type === 'string' && Object.hasOwn(handlers, data.type)) {
        handlers[data.type](ws, data);
    }
}

// --- Login & matchmaking ---
function handleLogin(ws, data) {
    if (ws.playerData || typeof data.name !== 'string') return;
    const name = data.name.trim().slice(0, 20) || 'Hráč';
    ws.playerData = { name, roomId: null, playerNumber: null };
    send(ws, { type: 'logged_in', name });
}

function handleFindGame(ws) {
    if (!ws.playerData || ws.playerData.roomId) return;

    if (waitingPlayer && waitingPlayer !== ws && waitingPlayer.readyState === WebSocket.OPEN) {
        const roomId = `room_${++roomIdCounter}`;
        const firstTurn = Math.random() < 0.5 ? 1 : 2;
        const room = {
            id: roomId, players: [waitingPlayer, ws], currentTurn: firstTurn,
            stonesThrown: { 1: 0, 2: 0 }, totalStonesThrown: 0,
            paused: false, phase: 'playing', pendingRestart: null,
            stoppedPlayers: new Set(), lastPositions: null, shotInProgress: false,
            stoppedTimeout: null, shotDeadline: 0, remainingShotTime: 0,
            turnTimeout: null, turnReady: false
        };

        waitingPlayer.playerData.roomId = roomId;
        waitingPlayer.playerData.playerNumber = 1;
        ws.playerData.roomId = roomId;
        ws.playerData.playerNumber = 2;
        rooms.set(roomId, room);

        send(waitingPlayer, { type: 'paired', opponent: ws.playerData.name, playerNumber: 1, firstTurn, config });
        send(ws, { type: 'paired', opponent: waitingPlayer.playerData.name, playerNumber: 2, firstTurn, config });
        waitingPlayer = null;

        startTurn(room, 500);
    } else {
        waitingPlayer = ws;
        send(ws, { type: 'waiting' });
    }
}

function handleCancelFind(ws) { if (waitingPlayer === ws) waitingPlayer = null; }

function startTurn(room, delay) {
    clearTimeout(room.turnTimeout);
    room.turnReady = false;
    room.turnTimeout = setTimeout(() => {
        room.turnReady = true;
        broadcast(room, { type: 'turn_start', player: room.currentTurn, stoneIndex: room.stonesThrown[room.currentTurn] });
    }, delay);
}

// --- Shot & physics sync ---
function startShotTimeout(room, duration) {
    room.shotDeadline = performance.now() + duration;
    room.stoppedTimeout = setTimeout(() => finishRound(room), duration);
}

function handleShot(ws, data) {
    const room = getRoom(ws);
    if (!room || room.phase !== 'playing' || room.paused || room.shotInProgress || !room.turnReady) return;
    const pn = ws.playerData.playerNumber;
    if (room.currentTurn !== pn) return;

    const { dx, dy, force, startX } = data;
    if (![dx, dy, force, startX].every(Number.isFinite)
        || Math.abs(Math.hypot(dx, dy) - 1) > 0.01
        || force <= 0 || force > config.maxForce) return;
    const radius = config.stoneRadius;
    room.shotInProgress = true;
    room.lastPositions = null;
    room.stoppedPlayers.clear();

    broadcast(room, {
        type: 'shot', player: pn, stoneIndex: room.stonesThrown[pn],
        dx, dy, force, startX: Math.max(radius, Math.min(config.field.width - radius, startX))
    });
    room.stonesThrown[pn]++;
    room.totalStonesThrown++;

    startShotTimeout(room, SHOT_TIMEOUT_MS);
}

function handleStonesStopped(ws, data) {
    const room = getRoom(ws);
    if (!room || !room.shotInProgress || room.stoppedPlayers.has(ws)) return;
    const { positions } = data;
    if (!Array.isArray(positions) || positions.length !== room.totalStonesThrown) return;
    const stones = new Set();
    for (const stone of positions) {
        if (!stone || ![1, 2].includes(stone.player)
            || !Number.isInteger(stone.stoneIndex) || stone.stoneIndex < 0
            || stone.stoneIndex >= room.stonesThrown[stone.player]
            || !Number.isFinite(stone.x) || !Number.isFinite(stone.y)) return;
        stones.add(`${stone.player}:${stone.stoneIndex}`);
    }
    if (stones.size !== positions.length) return;
    room.lastPositions ??= positions;
    room.stoppedPlayers.add(ws);
    if (!room.paused && room.stoppedPlayers.size === room.players.length) finishRound(room);
}

function finishRound(room) {
    room.shotInProgress = false;
    room.stoppedPlayers.clear();
    if (room.stoppedTimeout) { clearTimeout(room.stoppedTimeout); room.stoppedTimeout = null; }

    if (room.lastPositions) broadcast(room, { type: 'sync_positions', positions: room.lastPositions });

    if (room.totalStonesThrown >= config.stonesPerPlayer * 2) {
        room.phase = 'finished';
        const w = calcWinner(room.lastPositions);
        broadcast(room, {
            type: 'game_over', winner: w.player,
            winnerName: w.player > 0 ? room.players[w.player - 1].playerData.name : null,
            closestDistance: w.distance, positions: room.lastPositions
        });
    } else {
        room.currentTurn = room.currentTurn === 1 ? 2 : 1;
        startTurn(room, 300);
    }
}

function calcWinner(positions) {
    if (!positions?.length) return { player: 0, distance: null };
    let bestPlayer = 0, minDist = Infinity;
    for (const p of positions) {
        const d = Math.hypot(p.x - config.target.x, p.y - config.target.y);
        if (d < minDist) {
            minDist = d;
            bestPlayer = p.player;
        } else if (d === minDist && p.player !== bestPlayer) {
            bestPlayer = 0;
        }
    }
    return { player: bestPlayer, distance: Math.round(minDist * 10) / 10 };
}

// --- Chat & stone move ---
function handleChat(ws, data) {
    const room = getRoom(ws);
    if (!room || !ws.playerData) return;
    const text = typeof data.text === 'string' ? data.text.trim().slice(0, 200) : '';
    if (text) broadcast(room, { type: 'chat_message', player: ws.playerData.playerNumber, name: ws.playerData.name, text });
}

function handleMoveStone(ws, data) {
    const room = getRoom(ws);
    if (!room || room.phase !== 'playing' || room.paused || room.shotInProgress) return;
    if (room.currentTurn !== ws.playerData.playerNumber) return;
    const x = Number(data.startX);
    if (!Number.isFinite(x)) return;
    const r = config.stoneRadius;
    const opp = opponent(room, ws);
    if (opp) send(opp, { type: 'move_stone', startX: Math.max(r, Math.min(config.field.width - r, x)) });
}

// --- Pause ---
function handlePause(ws) {
    const room = getRoom(ws);
    if (!room || room.phase !== 'playing' || room.paused) return;
    if (room.currentTurn !== ws.playerData.playerNumber) return;
    room.paused = true;
    if (room.shotInProgress) {
        clearTimeout(room.stoppedTimeout);
        room.stoppedTimeout = null;
        room.remainingShotTime = Math.max(0, room.shotDeadline - performance.now());
    }
    broadcast(room, { type: 'paused', byName: ws.playerData.name });
}

function handleUnpause(ws) {
    const room = getRoom(ws);
    if (!room || !room.paused) return;
    room.paused = false;
    broadcast(room, { type: 'unpaused' });
    if (!room.shotInProgress) return;
    if (room.stoppedPlayers.size === room.players.length) {
        finishRound(room);
    } else {
        startShotTimeout(room, room.remainingShotTime);
    }
}

// --- Restart ---
function handleRestartRequest(ws) {
    const room = getRoom(ws);
    if (!room || room.pendingRestart !== null) return;
    room.pendingRestart = ws.playerData.playerNumber;
    const opp = opponent(room, ws);
    send(opp, { type: 'restart_requested', by: room.pendingRestart, byName: ws.playerData.name });
    send(ws, { type: 'restart_waiting' });
}

function handleRestartAccept(ws) {
    const room = getRoom(ws);
    if (!room || room.pendingRestart === null || room.pendingRestart === ws.playerData.playerNumber) return;
    const firstTurn = Math.random() < 0.5 ? 1 : 2;
    clearTimeout(room.stoppedTimeout);
    room.stoppedPlayers.clear();
    Object.assign(room, {
        currentTurn: firstTurn, stonesThrown: { 1: 0, 2: 0 }, totalStonesThrown: 0,
        paused: false, phase: 'playing', pendingRestart: null,
        lastPositions: null, shotInProgress: false, stoppedTimeout: null
    });
    broadcast(room, { type: 'restart_confirmed', firstTurn, config });
    startTurn(room, 500);
}

function handleRestartDecline(ws) {
    const room = getRoom(ws);
    if (!room || room.pendingRestart === null || room.pendingRestart === ws.playerData.playerNumber) return;
    const requester = room.players[room.pendingRestart - 1];
    room.pendingRestart = null;
    if (requester) send(requester, { type: 'restart_declined' });
}

// --- Leave / disconnect ---
function cleanupRoom(room, leaver) {
    clearTimeout(room.turnTimeout);
    clearTimeout(room.stoppedTimeout);
    const opp = opponent(room, leaver);
    if (opp?.readyState === WebSocket.OPEN) {
        send(opp, { type: 'opponent_disconnected' });
        opp.playerData.roomId = null;
        opp.playerData.playerNumber = null;
    }
    rooms.delete(room.id);
    if (leaver.playerData) { leaver.playerData.roomId = null; leaver.playerData.playerNumber = null; }
}

function handleLeaveGame(ws) {
    const room = getRoom(ws);
    if (room) cleanupRoom(room, ws);
    if (waitingPlayer === ws) waitingPlayer = null;
}

function handleDisconnect(ws) {
    if (waitingPlayer === ws) waitingPlayer = null;
    const room = getRoom(ws);
    if (room) cleanupRoom(room, ws);
}

// --- Start ---
const PORT = Number(process.env.PORT ?? 3000);
httpServer.listen(PORT, () => console.log(`Curling server bezi na http://localhost:${PORT}`));
