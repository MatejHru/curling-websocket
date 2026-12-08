class UI {
    constructor() {
        this.screens = document.querySelectorAll('.screen');
        this.overlays = document.querySelectorAll('.overlay');
    }

    showScreen(screenId) {
        this.screens.forEach((s) => s.classList.remove('active'));
        const screen = document.getElementById(screenId);
        if (screen) screen.classList.add('active');
    }

    showOverlay(overlayId) {
        const overlay = document.getElementById(overlayId);
        if (overlay) overlay.classList.add('active');
    }

    hideOverlay(overlayId) {
        const overlay = document.getElementById(overlayId);
        if (overlay) overlay.classList.remove('active');
    }

    hideAllOverlays() {
        this.overlays.forEach((o) => o.classList.remove('active'));
    }

    updateTurn(currentPlayer, myPlayer, playerNames) {
        const turnEl = document.getElementById('hud-turn');
        const isMyTurn = currentPlayer === myPlayer;
        const name = playerNames[currentPlayer] || `Hráč ${currentPlayer}`;
        const colorClass = currentPlayer === 1 ? 'player1-color' : 'player2-color';

        if (isMyTurn) {
            turnEl.innerHTML = `<strong style="color: #4caf50;">🎯 Tvoj ťah</strong>`;
        } else {
            const player = document.createElement('strong');
            player.className = colorClass;
            player.textContent = name;
            turnEl.replaceChildren('Ťah: ', player);
        }
    }

    updateStones(p1Remaining, p2Remaining, playerNames, total, currentTurn) {
        const totalStones = total || 4;
        const n1 = (playerNames && playerNames[1]) || 'Hráč 1';
        const n2 = (playerNames && playerNames[2]) || 'Hráč 2';

        const renderRow = (containerId, remaining, player, playerName) => {
            const el = document.getElementById(containerId);
            if (!el) return;
            el.innerHTML = '';

            const label = document.createElement('span');
            label.style.cssText = 'font-size:11px;color:#aaa;margin-right:4px;white-space:nowrap;';
            label.textContent = playerName + ':';
            el.appendChild(label);

            for (let i = 0; i < totalStones; i++) {
                const dot = document.createElement('div');
                dot.className = `stone-dot p${player}`;
                const isUsed = i >= remaining;
                const isNext = !isUsed && i === remaining - 1 && currentTurn === player;

                if (isUsed) dot.classList.add('used');
                else if (isNext) dot.classList.add('active-turn');
                el.appendChild(dot);
            }
        };

        renderRow('stones-p1', p1Remaining, 1, n1);
        renderRow('stones-p2', p2Remaining, 2, n2);
    }

    updateStatus(text) {
        const statusEl = document.getElementById('hud-status');
        statusEl.textContent = text;
    }

    showPause(byName) {
        document.getElementById('pause-info').textContent =
            `Hru pozastavil hráč ${byName}. Pokračovať môže ktorýkoľvek hráč.`;
        this.showOverlay('overlay-pause');
    }

    showGameOver(winnerName, isWinner, distance) {
        const titleEl = document.getElementById('gameover-title');
        const infoEl = document.getElementById('gameover-info');

        if (winnerName === null) {
            titleEl.textContent = '🤝 Remíza!';
            infoEl.textContent = distance === null
                ? 'Chýbajú konečné pozície kameňov.'
                : `Najbližšie kamene oboch hráčov sú rovnako ďaleko od cieľa (${distance} px).`;
        } else if (isWinner) {
            titleEl.textContent = '🏆 Vyhral si!';
            infoEl.textContent = `Tvoj kameň bol najbližšie k cieľu (${distance} px).`;
        } else {
            titleEl.textContent = '😔 Prehral si';
            infoEl.textContent = `Hráč ${winnerName} mal kameň najbližšie k cieľu (${distance} px).`;
        }

        this.showOverlay('overlay-gameover');
    }

    showRestartRequest(byName) {
        document.getElementById('restart-info').textContent =
            `Hráč ${byName} žiada o reštart hry.`;
        this.showOverlay('overlay-restart');
    }

    showDisconnect() {
        this.hideAllOverlays();
        this.showOverlay('overlay-disconnect');
    }

    addChatMessage(player, name, text) {
        const container = document.getElementById('chat-messages');
        if (!container) return;

        const msg = document.createElement('div');
        msg.className = 'chat-msg';

        const nameSpan = document.createElement('span');
        nameSpan.className = `chat-name p${player}`;
        nameSpan.textContent = name + ': ';

        const textSpan = document.createElement('span');
        textSpan.className = 'chat-text';
        textSpan.textContent = text;

        msg.appendChild(nameSpan);
        msg.appendChild(textSpan);
        container.appendChild(msg);
        container.scrollTop = container.scrollHeight;

        const panel = document.getElementById('chat-panel');
        if (panel && panel.classList.contains('chat-hidden')) {
            const toggle = document.getElementById('chat-toggle');
            if (toggle) {
                toggle.classList.remove('has-new');
                void toggle.offsetWidth;
                toggle.classList.add('has-new');
            }
        }
    }

    addChatSystem(text) {
        const container = document.getElementById('chat-messages');
        if (!container) return;

        const msg = document.createElement('div');
        msg.className = 'chat-system';
        msg.textContent = text;
        container.appendChild(msg);
        container.scrollTop = container.scrollHeight;
    }

    clearChat() {
        const container = document.getElementById('chat-messages');
        if (container) container.innerHTML = '';
    }
}
