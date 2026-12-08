class CurlingGame {
    constructor(canvas, config, myPlayer, network, ui) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.config = config;
        this.myPlayer = myPlayer;
        this.network = network;
        this.ui = ui;

        this.engine = Matter.Engine.create({ enableSleeping: false });
        this.engine.positionIterations = 10;
        this.engine.velocityIterations = 8;
        this.engine.constraintIterations = 2;
        this.engine.gravity.x = 0;
        this.engine.gravity.y = 0;
        this.world = this.engine.world;

        this.stones = [];
        this.activeStone = null;
        this.currentTurn = null;
        this.isMyTurn = false;
        this.paused = false;
        this.gameOver = false;
        this.waitingForStop = false;
        this.stoppedSent = false;
        this.stonesThrown = { 1: 0, 2: 0 };
        this.shotTime = 0;
        this.stopStableFrames = 0;
        this.playerNames = {};

        // Slingshot
        this.isDragging = false;
        this.dragStart = null;
        this.dragCurrent = null;

        this.scale = 1;
        this.running = true;
        this.animFrame = null;
            // Audio
            this.impactSound = new Audio('sounds/impact.wav');
            this.impactSound.preload = 'auto';
            this.lastImpactTime = 0;

        this.createWalls();
    this.setupWallContactFix();
        this.setupInput();
        this.resize();
        this._resizeHandler = () => this.resize();
        window.addEventListener('resize', this._resizeHandler);
        this.loop();
    }

    // --- Walls (zero friction so stones bounce off cleanly) ---
    createWalls() {
        const w = this.config.field.width, h = this.config.field.height, t = 140;
        const opts = { isStatic: true, restitution: this.config.wallRestitution ?? 0.3, friction: 0, frictionStatic: 0, label: 'wall' };
        this.walls = [
            Matter.Bodies.rectangle(w / 2, -t / 2, w + 2 * t, t, opts),
            Matter.Bodies.rectangle(w / 2, h + t / 2, w + 2 * t, t, opts),
            Matter.Bodies.rectangle(-t / 2, h / 2, t, h + 2 * t, opts),
            Matter.Bodies.rectangle(w + t / 2, h / 2, t, h + 2 * t, opts)
        ];
        Matter.Composite.add(this.world, this.walls);
    }

    setupWallContactFix() {
        this._collisionHandler = (event) => {
            const donePairs = new Set();
            const doneWall = new Set();

            for (const pair of event.pairs) {
                const a = pair.bodyA;
                const b = pair.bodyB;
                const aIsStone = a.label?.startsWith('stone_');
                const bIsStone = b.label?.startsWith('stone_');

                // Stone vs stone — elastic billiard collision
                if (aIsStone && bIsStone) {
                    const pairKey = [a.id, b.id].sort().join('_');
                    if (!donePairs.has(pairKey)) {
                        donePairs.add(pairKey);
                        this.applyStoneStoneCollision(a, b);
                    }
                    continue;
                }

                // Stone vs wall — anti-stick fix
                let stoneBody = null, wallBody = null;
                if (aIsStone && b.label === 'wall') { stoneBody = a; wallBody = b; }
                else if (bIsStone && a.label === 'wall') { stoneBody = b; wallBody = a; }
                if (!stoneBody || !wallBody || doneWall.has(stoneBody.id)) continue;
                doneWall.add(stoneBody.id);
                this.applyWallContactFix(stoneBody, wallBody);
            }
        };

        Matter.Events.on(this.engine, 'collisionStart', this._collisionHandler);
        Matter.Events.on(this.engine, 'collisionActive', this._collisionHandler);
    }

    // Realistic elastic collision — equal-mass billiard physics.
    // Normal component (along line of centers) swaps between the two stones.
    // Tangential component stays — creates realistic angle deflections.
    applyStoneStoneCollision(bodyA, bodyB) {
        const stoneA = this.stones.find((s) => s.body === bodyA);
        const stoneB = this.stones.find((s) => s.body === bodyB);
        if (!stoneA || !stoneB) return;
        // Apply to moving stones; also wake stopped stones so they can move away
        if (stoneA.shot) stoneA.stopped = false;
        if (stoneB.shot) stoneB.stopped = false;

        const va = bodyA.velocity;
        const vb = bodyB.velocity;
        const pa = bodyA.position;
        const pb = bodyB.position;

        // Unit vector from A → B (collision normal)
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = dx / dist;
        const ny = dy / dist;

        // Project velocities onto normal
        const vanDot = va.x * nx + va.y * ny;  // A normal component
        const vbnDot = vb.x * nx + vb.y * ny;  // B normal component

        // Only resolve if A is approaching B along the normal
        if (vanDot - vbnDot <= 0) return;

        // Energy retention (1.0 = perfectly elastic, 0.9 = slight energy loss like real granite on ice)
        const e = 0.92;

        // Equal-mass elastic: swap normal components (scaled by e)
        const vanNew = vbnDot * e;
        const vbnNew = vanDot * e;
        const delta = vanNew - vanDot;

        Matter.Body.setVelocity(bodyA, {
            x: va.x + delta * nx,
            y: va.y + delta * ny
        });
        Matter.Body.setVelocity(bodyB, {
            x: vb.x + (vbnNew - vbnDot) * nx,
            y: vb.y + (vbnNew - vbnDot) * ny
        });

        // Separate slightly to avoid overlap triggering repeated corrections
        const overlap = (this.config.stoneRadius * 2) - dist;
        if (overlap > 0) {
            const sep = (overlap / 2) + 0.5;
            Matter.Body.setPosition(bodyA, { x: pa.x - nx * sep, y: pa.y - ny * sep });
            Matter.Body.setPosition(bodyB, { x: pb.x + nx * sep, y: pb.y + ny * sep });
        }

            // Play impact sound (deduplicate every 100ms)
            const now = Date.now();
            if (now - this.lastImpactTime > 100) {
                this.lastImpactTime = now;
                const impactForce = Math.abs(vanDot - vbnDot);
                this.impactSound.volume = Math.min(0.7, 0.2 + (impactForce / 10) * 0.5);
                this.impactSound.currentTime = 0;
                this.impactSound.play().catch(() => {});
            }
    }

    applyWallContactFix(stoneBody, wallBody) {
        const stone = this.stones.find((s) => s.body === stoneBody);
        if (!stone || !stone.shot) return;

        const w = this.config.field.width;
        const h = this.config.field.height;
        const r = this.config.stoneRadius;
        const p = stoneBody.position;
        const v = stoneBody.velocity;

        let nx = 0;
        let ny = 0;
        if (wallBody.position.x < 0) nx = 1;
        else if (wallBody.position.x > w) nx = -1;
        else if (wallBody.position.y < 0) ny = 1;
        else ny = -1;

        const vn = v.x * nx + v.y * ny;
        const minOut = 0.12;
        const tangentDamp = 0.6;

        // If normal speed is too small, force a tiny push away from wall.
        if (vn < minOut) {
            const tx = v.x - vn * nx;
            const ty = v.y - vn * ny;
            const out = Math.max(minOut, -vn * 0.6);

            Matter.Body.setVelocity(stoneBody, {
                x: tx * tangentDamp + nx * out,
                y: ty * tangentDamp + ny * out
            });

            const eps = 0.6;
            if (nx > 0) Matter.Body.setPosition(stoneBody, { x: Math.max(p.x, r + eps), y: p.y });
            else if (nx < 0) Matter.Body.setPosition(stoneBody, { x: Math.min(p.x, w - r - eps), y: p.y });
            else if (ny > 0) Matter.Body.setPosition(stoneBody, { x: p.x, y: Math.max(p.y, r + eps) });
            else Matter.Body.setPosition(stoneBody, { x: p.x, y: Math.min(p.y, h - r - eps) });

                // Play impact sound (deduplicate every 100ms)
                const now = Date.now();
                if (now - this.lastImpactTime > 100) {
                    this.lastImpactTime = now;
                    this.impactSound.volume = Math.min(0.7, Math.abs(vn) / 5);
                    this.impactSound.currentTime = 0;
                    this.impactSound.play().catch(() => {});
                }
        }
    }

    // --- Responsive canvas ---
    resize() {
        const container = document.getElementById('game-container');
        const maxW = container.clientWidth - 10, maxH = container.clientHeight - 10;
        const fw = this.config.field.width, fh = this.config.field.height;
        const aspect = fw / fh;
        let cw, ch;
        if (maxW / maxH > aspect) { ch = maxH; cw = ch * aspect; }
        else { cw = maxW; ch = cw / aspect; }
        this.canvas.width = Math.max(1, Math.floor(cw));
        this.canvas.height = Math.max(1, Math.floor(ch));
        this.scale = cw / fw || 1;
    }

    // --- Input: slingshot + keyboard move ---
    setupInput() {
        const worldPos = (e) => {
            const rect = this.canvas.getBoundingClientRect();
            return { x: (e.clientX - rect.left) / this.scale, y: (e.clientY - rect.top) / this.scale };
        };

        const onDown = (e) => {
            if (e.button !== 0 || !e.isPrimary || this.isDragging || !this.isMyTurn
                || !this.activeStone || this.paused || this.gameOver) return;
            const pos = worldPos(e);
            const s = this.activeStone.body.position;
            if (Math.hypot(pos.x - s.x, pos.y - s.y) < this.config.stoneRadius * 2.5) {
                this.isDragging = true;
                this.dragStart = { x: s.x, y: s.y };
                this.dragCurrent = pos;
                this.canvas.setPointerCapture(e.pointerId);
                e.preventDefault();
            }
        };
        const cancelDrag = () => {
            this.isDragging = false;
            this.dragStart = null;
            this.dragCurrent = null;
        };
        const onMove = (e) => { if (this.isDragging && e.isPrimary) this.dragCurrent = worldPos(e); };
        const onUp = (e) => {
            if (!this.isDragging || !e.isPrimary) return;
            if (!this.activeStone || this.paused || this.gameOver) {
                cancelDrag();
                return;
            }
            this.dragCurrent = worldPos(e);
            const dx = this.dragStart.x - this.dragCurrent.x;
            const dy = this.dragStart.y - this.dragCurrent.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 10) {
                const ratio = Math.min(dist, this.config.maxDragDistance) / this.config.maxDragDistance;
                const len = dist;
                this.network.send({ type: 'shot', dx: dx / len, dy: dy / len, force: ratio * this.config.maxForce, startX: this.activeStone.body.position.x });
            }
            cancelDrag();
        };

        this.inputListeners = new AbortController();
        const options = { signal: this.inputListeners.signal };
        this.canvas.addEventListener('pointerdown', onDown, options);
        this.canvas.addEventListener('pointermove', onMove, options);
        this.canvas.addEventListener('pointerup', onUp, options);
        this.canvas.addEventListener('lostpointercapture', cancelDrag, options);

        this._onKeyDown = (e) => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
            if (!this.isMyTurn || !this.activeStone || this.activeStone.shot || this.paused || this.gameOver || this.isDragging) return;
            const step = 8, r = this.config.stoneRadius, pos = this.activeStone.body.position;
            let nx = pos.x;
            if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') nx = Math.max(r, pos.x - step);
            else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') nx = Math.min(this.config.field.width - r, pos.x + step);
            else return;
            e.preventDefault();
            Matter.Body.setPosition(this.activeStone.body, { x: nx, y: pos.y });
            this.network.send({ type: 'move_stone', startX: nx });
        };
        window.addEventListener('keydown', this._onKeyDown, options);
    }

    moveActiveStone(startX) {
        if (!this.activeStone || this.activeStone.shot) return;
        const r = this.config.stoneRadius;
        Matter.Body.setPosition(this.activeStone.body, {
            x: Math.max(r, Math.min(this.config.field.width - r, startX)),
            y: this.activeStone.body.position.y
        });
    }

    // --- Game loop ---
    loop() {
        if (!this.running) return;
        if (!this.paused && !this.gameOver) {
            Matter.Engine.update(this.engine, 1000 / 60);
            this.checkStopped();
        }
        this.render();
        this.animFrame = requestAnimationFrame(() => this.loop());
    }

    checkStopped() {
        if (!this.waitingForStop || this.stoppedSent) return;
        if (Date.now() - this.shotTime < 800) return;
        const shot = this.stones.filter(s => s.shot);
        if (!shot.length) return;
        const thresh = this.config.stopThreshold ?? 0.04;
        this.stopStableFrames = shot.every(s => s.body.speed < thresh) ? this.stopStableFrames + 1 : 0;
        if (this.stopStableFrames >= 12) {
            shot.forEach(s => { Matter.Body.setVelocity(s.body, { x: 0, y: 0 }); s.stopped = true; });
            this.stoppedSent = true;
            this.waitingForStop = false;
            this.stopStableFrames = 0;
            this.network.send({
                type: 'stones_stopped',
                positions: shot.map(s => ({
                    player: s.player, stoneIndex: s.stoneIndex,
                    x: Math.round(s.body.position.x * 100) / 100,
                    y: Math.round(s.body.position.y * 100) / 100
                }))
            });
            this.ui.updateStatus('Kamene sa zastavili...');
        }
    }

    // --- Stone creation (ZERO friction = no sticking) ---
    createActiveStone(player, stoneIndex) {
        const existing = this.stones.find(s => s.player === player && s.stoneIndex === stoneIndex && !s.shot);
        if (existing) { this.activeStone = existing; return; }

        const { x, y } = this.config.startPosition;
        const body = Matter.Bodies.circle(x, y, this.config.stoneRadius, {
            friction: 0,
            frictionStatic: 0,
            frictionAir: this.config.frictionAir ?? 0.002,
            restitution: this.config.restitution ?? 0.55,
            density: 0.004,
            inertia: Infinity,
            inverseInertia: 0,
            label: `stone_${player}_${stoneIndex}`
        });
        Matter.Body.setVelocity(body, { x: 0, y: 0 });
        Matter.Composite.add(this.world, body);
        const stone = { body, player, stoneIndex, shot: false, stopped: false };
        this.stones.push(stone);
        this.activeStone = stone;
    }

    executeShot(player, stoneIndex, dx, dy, force, startX) {
        dx = Number(dx); dy = Number(dy); force = Number(force); startX = Number(startX);
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(force)) return;
        const dirLen = Math.hypot(dx, dy);
        if (dirLen <= 0) return;

        const maxF = this.config.maxForce || 0.05;
        const ratio = Math.max(0, Math.min(force, maxF)) / maxF;
        const speed = Math.max(1.2, ratio * (this.config.maxLaunchSpeed || 20));

        let stone = this.activeStone;
        if (!stone || stone.player !== player || stone.stoneIndex !== stoneIndex) {
            this.createActiveStone(player, stoneIndex);
            stone = this.activeStone;
        }

        // Wake all stopped stones for collision
        this.stones.forEach(s => { if (s.shot && s.stopped) s.stopped = false; });

        // Position at startX
        if (Number.isFinite(startX) && startX > 0) {
            const r = this.config.stoneRadius;
            Matter.Body.setPosition(stone.body, { x: Math.max(r, Math.min(this.config.field.width - r, startX)), y: stone.body.position.y });
        }

        Matter.Body.setVelocity(stone.body, { x: (dx / dirLen) * speed, y: (dy / dirLen) * speed });
        stone.shot = true;
        stone.stopped = false;
        this.shotTime = Date.now();
        this.stonesThrown[player] = Math.max(this.stonesThrown[player], stoneIndex + 1);
        this.activeStone = null;
        this.waitingForStop = true;
        this.stoppedSent = false;
        this.stopStableFrames = 0;
        this.isDragging = false;
        this.dragStart = null;
        this.dragCurrent = null;
        this.isMyTurn = false;
        this.ui.updateStatus('Kamen leti...');
        this.ui.updateStones(this.config.stonesPerPlayer - this.stonesThrown[1], this.config.stonesPerPlayer - this.stonesThrown[2], this.playerNames, this.config.stonesPerPlayer, null);
    }

    setTurn(player, stoneIndex) {
        if (this.activeStone && !this.activeStone.shot) {
            Matter.Composite.remove(this.world, this.activeStone.body);
            this.stones = this.stones.filter(s => s !== this.activeStone);
            this.activeStone = null;
        }
        this.currentTurn = player;
        this.isMyTurn = (player === this.myPlayer);
        this.stonesThrown[player] = stoneIndex;
        this.createActiveStone(player, stoneIndex);
        this.ui.updateTurn(player, this.myPlayer, this.playerNames);
        this.ui.updateStones(this.config.stonesPerPlayer - this.stonesThrown[1], this.config.stonesPerPlayer - this.stonesThrown[2], this.playerNames, this.config.stonesPerPlayer, player);
        this.ui.updateStatus(this.isMyTurn ? 'Mier a vystrel!' : 'Cakaj na tah protihraca...');
    }

    syncPositions(positions) {
        for (const pos of positions) {
            const x = Number(pos.x), y = Number(pos.y);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            const stone = this.stones.find(s => s.player === pos.player && s.stoneIndex === pos.stoneIndex && s.shot);
            if (stone) {
                Matter.Body.setPosition(stone.body, { x, y });
                Matter.Body.setVelocity(stone.body, { x: 0, y: 0 });
                stone.stopped = true;
            }
        }
        this.waitingForStop = false;
        this.stoppedSent = false;
    }

    reset() {
        this.stones.forEach(s => Matter.Composite.remove(this.world, s.body));
        this.stones = [];
        this.activeStone = null;
        this.currentTurn = null;
        this.isMyTurn = false;
        this.paused = false;
        this.gameOver = false;
        this.waitingForStop = false;
        this.stoppedSent = false;
        this.stonesThrown = { 1: 0, 2: 0 };
        this.shotTime = 0;
        this.stopStableFrames = 0;
        this.isDragging = false;
        this.dragStart = null;
        this.dragCurrent = null;
    }

    destroy() {
        this.running = false;
        if (this.animFrame) cancelAnimationFrame(this.animFrame);
        window.removeEventListener('resize', this._resizeHandler);
        this.inputListeners.abort();
        if (this._collisionHandler) {
            Matter.Events.off(this.engine, 'collisionStart', this._collisionHandler);
            Matter.Events.off(this.engine, 'collisionActive', this._collisionHandler);
        }
            if (this.impactSound) this.impactSound.pause();
        Matter.Engine.clear(this.engine);
    }

    // --- Rendering ---
    render() {
        const ctx = this.ctx, s = this.scale;
        const fw = this.config.field.width, fh = this.config.field.height;
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        // Ice background
        const grad = ctx.createLinearGradient(0, 0, 0, fh * s);
        grad.addColorStop(0, '#d4e8f0');
        grad.addColorStop(0.5, '#e4f2f9');
        grad.addColorStop(1, '#cde0eb');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, fw * s, fh * s);

        // Border
        ctx.strokeStyle = '#3a5068';
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, fw * s - 4, fh * s - 4);

        // Center line
        ctx.beginPath();
        ctx.moveTo(fw / 2 * s, 0);
        ctx.lineTo(fw / 2 * s, fh * s);
        ctx.strokeStyle = 'rgba(58,80,104,0.15)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Tee line
        ctx.beginPath();
        ctx.moveTo(0, this.config.target.y * s);
        ctx.lineTo(fw * s, this.config.target.y * s);
        ctx.strokeStyle = 'rgba(58,80,104,0.2)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Move hint
        if (this.isMyTurn && this.activeStone && !this.activeStone.shot && !this.isDragging) {
            ctx.font = `${Math.max(10, 11 * s)}px Arial`;
            ctx.fillStyle = 'rgba(58,80,104,0.5)';
            ctx.textAlign = 'center';
            ctx.fillText('<- A/D alebo sipky na posun ->', fw / 2 * s, (this.config.startPosition.y + 70) * s);
            ctx.textAlign = 'left';
        }

        // Target
        this.drawTarget(ctx, s);

        // Start marker
        const sp = this.config.startPosition;
        ctx.beginPath();
        ctx.arc(sp.x * s, sp.y * s, (this.config.stoneRadius + 8) * s, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(100,100,100,0.25)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Stones
        this.stones.forEach(stone => this.drawStone(ctx, s, stone));

        // Slingshot
        if (this.isDragging && this.activeStone && this.dragStart && this.dragCurrent) {
            this.drawSlingshot(ctx, s);
        }
    }

    drawTarget(ctx, s) {
        const { x, y, radius } = this.config.target;
        const rings = [
            { r: radius, color: '#1565c0' },
            { r: radius * 0.75, color: '#ffffff' },
            { r: radius * 0.5, color: '#c62828' },
            { r: radius * 0.25, color: '#ffffff' }
        ];
        for (const ring of rings) {
            ctx.beginPath();
            ctx.arc(x * s, y * s, ring.r * s, 0, Math.PI * 2);
            ctx.fillStyle = ring.color;
            ctx.fill();
            ctx.strokeStyle = 'rgba(0,0,0,0.2)';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x * s, y * s, 4 * s, 0, Math.PI * 2);
        ctx.fillStyle = '#c62828';
        ctx.fill();
    }

    drawStone(ctx, s, stone) {
        const x = stone.body.position.x, y = stone.body.position.y, r = this.config.stoneRadius;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;

        const colors = {
            1: { fill: '#d32f2f', stroke: '#8e0000', hi: '#ff6659', handle: '#b71c1c' },
            2: { fill: '#1976d2', stroke: '#004ba0', hi: '#63a4ff', handle: '#0d47a1' }
        };
        const c = colors[stone.player];
        if (!c) return;

        // Shadow
        ctx.beginPath();
        ctx.arc((x + 2) * s, (y + 2) * s, r * s, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.2)';
        ctx.fill();

        // Body gradient
        const g = ctx.createRadialGradient((x - r * 0.3) * s, (y - r * 0.3) * s, 0, x * s, y * s, r * s);
        g.addColorStop(0, c.hi);
        g.addColorStop(0.7, c.fill);
        g.addColorStop(1, c.stroke);
        ctx.beginPath();
        ctx.arc(x * s, y * s, r * s, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Handle
        ctx.beginPath();
        ctx.arc(x * s, y * s, r * 0.45 * s, 0, Math.PI * 2);
        ctx.strokeStyle = c.handle;
        ctx.lineWidth = 3 * s;
        ctx.stroke();

        // Highlight
        ctx.beginPath();
        ctx.arc((x - r * 0.2) * s, (y - r * 0.2) * s, r * 0.15 * s, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.fill();

        // Active glow
        if (stone === this.activeStone && this.isMyTurn && !stone.shot) {
            ctx.beginPath();
            ctx.arc(x * s, y * s, (r + 5) * s, 0, Math.PI * 2);
            const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 300);
            ctx.strokeStyle = `rgba(255,215,0,${0.5 + pulse * 0.5})`;
            ctx.lineWidth = 3;
            ctx.setLineDash([8, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
        }
    }

    drawSlingshot(ctx, s) {
        const sx = this.dragStart.x, sy = this.dragStart.y;
        const mx = this.dragCurrent.x, my = this.dragCurrent.y;
        const pullDist = Math.hypot(mx - sx, my - sy);
        if (pullDist < 5) return;

        const shotDx = sx - mx, shotDy = sy - my;
        const shotLen = Math.hypot(shotDx, shotDy);
        const nx = shotDx / shotLen, ny = shotDy / shotLen;
        const ratio = Math.min(pullDist, this.config.maxDragDistance) / this.config.maxDragDistance;

        // Pull line
        ctx.beginPath();
        ctx.moveTo(sx * s, sy * s);
        ctx.lineTo(mx * s, my * s);
        ctx.strokeStyle = `rgba(255,152,0,${0.5 + ratio * 0.5})`;
        ctx.lineWidth = 2 + ratio * 2;
        ctx.stroke();

        // Pull dot
        ctx.beginPath();
        ctx.arc(mx * s, my * s, 6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,152,0,0.8)';
        ctx.fill();

        // Arrow
        const arrowLen = ratio * 120;
        const ex = sx + nx * arrowLen, ey = sy + ny * arrowLen;
        const ag = ctx.createLinearGradient(sx * s, sy * s, ex * s, ey * s);
        ag.addColorStop(0, `rgba(76,175,80,${0.6 + ratio * 0.4})`);
        ag.addColorStop(1, 'rgba(76,175,80,0.1)');
        ctx.beginPath();
        ctx.moveTo(sx * s, sy * s);
        ctx.lineTo(ex * s, ey * s);
        ctx.strokeStyle = ag;
        ctx.lineWidth = 3 + ratio * 3;
        ctx.stroke();

        if (arrowLen > 15) {
            const angle = Math.atan2(ny, nx);
            ctx.beginPath();
            ctx.moveTo(ex * s, ey * s);
            ctx.lineTo((ex - 12 * Math.cos(angle - 0.4)) * s, (ey - 12 * Math.sin(angle - 0.4)) * s);
            ctx.moveTo(ex * s, ey * s);
            ctx.lineTo((ex - 12 * Math.cos(angle + 0.4)) * s, (ey - 12 * Math.sin(angle + 0.4)) * s);
            ctx.strokeStyle = `rgba(76,175,80,${0.6 + ratio * 0.4})`;
            ctx.lineWidth = 3;
            ctx.stroke();
        }

        // Force %
        const pct = Math.round(ratio * 100);
        const fontPx = Math.max(12, 13 * s);
        ctx.font = `bold ${fontPx}px Arial`;
        const color = ratio < 0.33 ? '#4caf50' : ratio < 0.66 ? '#ff9800' : '#f44336';
        const tx = (mx + 18) * s, ty = (my - 18) * s;
        const tw = ctx.measureText(`${pct}%`).width;
        const padX = 6;
        const boxH = Math.ceil(fontPx * 1.35);
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(tx - padX, ty - boxH * 0.8, tw + padX * 2, boxH);
        ctx.fillStyle = color;
        ctx.fillText(`${pct}%`, tx, ty);
    }
}
