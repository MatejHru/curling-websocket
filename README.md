# Curling WebSocket Game

A real-time browser curling game for two players, built with Node.js, WebSockets and Matter.js. Each side throws four stones on a shared rink. The closest stone to the centre wins, and equal distances result in a draw.

## Gameplay

![A two-player curling match with the rink, remaining stones and chat visible](docs/screenshots/match.jpg)

## Run locally

```sh
docker compose up --build -d
```

Open [localhost:8101](http://127.0.0.1:8101/) in two windows, enter a different nickname in each, and choose **Hrať** in both.

On your turn, use the left and right arrow keys to position the stone, then drag it away from the target and release. A longer drag gives the shot more force. Between shots, try the chat, pause and rematch controls.

To run without Docker, use Node.js 24 and run `npm ci` followed by `npm start` inside `server/`. Open [localhost:3000](http://localhost:3000/).

## How it works

The Node.js process serves the UI, Matter.js and the WebSocket endpoint on the same origin. The server pairs players and tracks turns, shot counts and rematches. The browsers simulate collisions and report resting positions for synchronization. This design is suitable for a casual game between peers. Competitive play would require authoritative physics on the server.

`server/game-config.json` contains the field dimensions, scoring target and physics settings. Docker binds to the local interface. Set `CURLING_PORT` to change the host port. Stop the local instance with `docker compose down`.

The stone collision sound in `client/sounds/impact.wav` was synthesized for this project.

## Check the demo

Complete eight alternating shots and check that both windows show the same result. Try pausing during a shot, resuming, and accepting a rematch from the other window.
