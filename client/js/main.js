(function () {
    'use strict';

    const network = new Network();
    const ui = new UI();
    let game = null;
    let myName = '';
    let myPlayer = 0;
    let opponentName = '';
    let gameConfig = null;
    let playerNames = {};

    document.getElementById('nickname-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') document.getElementById('btn-login').click();
    });

    document.getElementById('btn-login').addEventListener('click', async (event) => {
        const input = document.getElementById('nickname-input');
        const button = event.currentTarget;
        const name = input.value.trim();
        if (!name) {
            input.focus();
            return;
        }

        button.disabled = true;
        try {
            await network.connect();
            network.send({ type: 'login', name });
        } catch (e) {
            alert('Nepodarilo sa pripojiť na server. Skontrolujte pripojenie.');
        } finally {
            button.disabled = false;
        }
    });

    document.getElementById('btn-play').addEventListener('click', () => {
        network.send({ type: 'find_game' });
        ui.showScreen('screen-lobby');
    });

    document.getElementById('btn-rules').addEventListener('click', () => {
        ui.showOverlay('overlay-rules');
    });

    document.getElementById('btn-close-rules').addEventListener('click', () => {
        ui.hideOverlay('overlay-rules');
    });

    document.getElementById('btn-disconnect').addEventListener('click', () => {
        network.disconnect();
        ui.showScreen('screen-login');
    });

    document.getElementById('btn-cancel-find').addEventListener('click', () => {
        network.send({ type: 'cancel_find' });
        ui.showScreen('screen-menu');
    });

    document.getElementById('btn-pause').addEventListener('click', () => {
        network.send({ type: 'pause' });
    });

    document.getElementById('btn-restart-game').addEventListener('click', () => {
        network.send({ type: 'restart_request' });
    });

    document.getElementById('btn-leave').addEventListener('click', () => {
        if (confirm('Naozaj chceš opustiť hru?')) {
            leaveGame();
        }
    });

    document.getElementById('btn-unpause').addEventListener('click', () => {
        network.send({ type: 'unpause' });
    });

    document.getElementById('btn-new-game').addEventListener('click', () => {
        network.send({ type: 'restart_request' });
        ui.hideOverlay('overlay-gameover');
        ui.showOverlay('overlay-restart-wait');
    });

    document.getElementById('btn-back-menu').addEventListener('click', () => {
        leaveGame();
    });

    document.getElementById('btn-accept-restart').addEventListener('click', () => {
        network.send({ type: 'restart_accept' });
        ui.hideOverlay('overlay-restart');
    });

    document.getElementById('btn-decline-restart').addEventListener('click', () => {
        network.send({ type: 'restart_decline' });
        ui.hideOverlay('overlay-restart');
    });

    document.getElementById('btn-back-menu-dc').addEventListener('click', () => {
        leaveGame();
    });

    document.getElementById('chat-toggle').addEventListener('click', () => {
        const panel = document.getElementById('chat-panel');
        panel.classList.toggle('chat-hidden');
        const toggle = document.getElementById('chat-toggle');
        toggle.classList.remove('has-new');
        if (!panel.classList.contains('chat-hidden')) {
            document.getElementById('chat-input').focus();
        }
    });

    document.getElementById('chat-send').addEventListener('click', () => {
        sendChatMessage();
    });

    document.getElementById('chat-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendChatMessage();
        e.stopPropagation();
    });

    function sendChatMessage() {
        const input = document.getElementById('chat-input');
        const text = input.value.trim();
        if (!text) return;
        network.send({ type: 'chat_message', text });
        input.value = '';
    }

    network.on('logged_in', (data) => {
        myName = data.name;
        document.getElementById('player-name').textContent = myName;
        ui.showScreen('screen-menu');
    });

    network.on('waiting', () => {
        ui.showScreen('screen-lobby');
    });

    network.on('paired', (data) => {
        myPlayer = data.playerNumber;
        opponentName = data.opponent;
        gameConfig = data.config;

        playerNames = {
            [myPlayer]: myName,
            [myPlayer === 1 ? 2 : 1]: opponentName
        };

        startGame();
    });

    network.on('turn_start', (data) => {
        if (game) game.setTurn(data.player, data.stoneIndex);
    });

    network.on('shot', (data) => {
        if (game) game.executeShot(data.player, data.stoneIndex, data.dx, data.dy, data.force, data.startX);
    });

    network.on('move_stone', (data) => {
        if (game) game.moveActiveStone(data.startX);
    });

    network.on('chat_message', (data) => {
        ui.addChatMessage(data.player, data.name, data.text);
    });

    network.on('sync_positions', (data) => {
        if (game) game.syncPositions(data.positions);
    });

    network.on('game_over', (data) => {
        if (game) {
            game.gameOver = true;
            const isWinner = data.winner === myPlayer;
            ui.showGameOver(data.winnerName, isWinner, data.closestDistance);
        }
    });

    network.on('paused', (data) => {
        if (game) {
            game.paused = true;
            ui.showPause(data.byName);
        }
    });

    network.on('unpaused', () => {
        if (game) {
            game.paused = false;
            ui.hideOverlay('overlay-pause');
        }
    });

    network.on('restart_requested', (data) => {
        ui.hideAllOverlays();
        ui.showRestartRequest(data.byName);
    });

    network.on('restart_waiting', () => {
        ui.hideAllOverlays();
        ui.showOverlay('overlay-restart-wait');
    });

    network.on('restart_confirmed', (data) => {
        ui.hideAllOverlays();
        gameConfig = data.config;

        if (game) {
            game.reset();
        }
        ui.clearChat();
        ui.addChatSystem('Hra bola reštartovaná!');
    });

    network.on('restart_declined', () => {
        ui.hideOverlay('overlay-restart-wait');
        ui.updateStatus('Reštart bol odmietnutý.');
    });

    network.on('opponent_disconnected', () => {
        if (game) game.paused = true;
        ui.showDisconnect();
    });

    network.on('connection_lost', () => {
        if (game) game.paused = true;
        ui.hideAllOverlays();
        ui.showDisconnect();
    });

    function startGame() {
        ui.showScreen('screen-game');
        ui.clearChat();

        const canvas = document.getElementById('game-canvas');

        if (game) game.destroy();

        game = new CurlingGame(canvas, gameConfig, myPlayer, network, ui);
        game.playerNames = playerNames;

        // Pociatocne UI
        ui.updateStones(
            gameConfig.stonesPerPlayer,
            gameConfig.stonesPerPlayer,
            playerNames,
            gameConfig.stonesPerPlayer,
            null
        );
        ui.updateStatus('Hra začína!');
        ui.addChatSystem(`Hra začala! ${playerNames[1]} vs ${playerNames[2]}`);
    }

    function leaveGame() {
        network.send({ type: 'leave_game' });
        ui.hideAllOverlays();

        if (game) {
            game.destroy();
            game = null;
        }

        myPlayer = 0;
        opponentName = '';
        ui.showScreen('screen-menu');
    }

})();
