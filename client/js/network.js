class Network {
    constructor() {
        this.ws = null;
        this.handlers = Object.create(null);
        this.connected = false;
    }

    connect() {
        return new Promise((resolve, reject) => {
            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            const url = `${protocol}//${window.location.host}/ws/`;

            this.ws = new WebSocket(url);

            this.ws.onopen = () => {
                this.connected = true;
                resolve();
            };

            this.ws.onmessage = (event) => {
                let data;
                try {
                    data = JSON.parse(event.data);
                } catch (e) {
                    console.error('Neplatna sprava:', event.data);
                    return;
                }
                this._dispatch(data);
            };

            this.ws.onclose = () => {
                this.connected = false;
                this._dispatch({ type: 'connection_lost' });
            };

            this.ws.onerror = (err) => {
                reject(err);
            };
        });
    }

    send(data) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    }

    on(type, handler) {
        if (!this.handlers[type]) this.handlers[type] = [];
        this.handlers[type].push(handler);
    }

    off(type) {
        delete this.handlers[type];
    }

    _dispatch(data) {
        const handlers = this.handlers[data.type];
        if (!handlers) return;
        handlers.forEach((h) => h(data));
    }

    disconnect() {
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.connected = false;
    }
}
