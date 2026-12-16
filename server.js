// Anush Aryal

const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PUBLIC_DIR = path.join(__dirname, "Public");
const PORT = process.env.PORT || 3000; // Render supplies PORT

// Serve the page at "/" and every file inside public
app.use(express.static(PUBLIC_DIR, { index: "BabylonJS_glb.html" }));

// List the GLB files the host can choose from
app.get("/models", (req, res) => {
    const files = fs.readdirSync(PUBLIC_DIR)
        .filter(name => name.toLowerCase().endsWith(".glb"));
    res.json(files);
});

// Shared scene information
let sceneState = {
    models: []
};
let nextModelId = 0;   // unique id for every model ever added

let host = null;
let hostToken = null; // secret given only to the host so only it can upload

// Make a client the host and send it its role
function makeHost(client) {
    host = client;
    hostToken = crypto.randomUUID();
    client.role = "host";
    client.send(JSON.stringify({ type: "role", role: "host", token: hostToken }));
}

// Upload a GLB from the host's browser into the public folder.
// type: () => true reads the file whatever type the browser labels it
// (Windows browsers usually send .glb files with no type at all).
const MAX_UPLOAD = "100mb";
app.post("/upload", express.raw({ type: () => true, limit: MAX_UPLOAD }), (req, res) => {
    if (host === null || req.get("X-Host-Token") !== hostToken) {
        return res.status(403).json({ error: "Only the host can upload." });
    }

    // Keep only the file name and swap unusual characters, e.g. "my model (1).glb" -> "my_model__1_.glb"
    const original = path.basename(String(req.query.name || ""));
    const fileName = original.replace(/[^\w.\-]/g, "_");
    if (!fileName.toLowerCase().endsWith(".glb")) {
        return res.status(400).json({ error: "Only .glb files can be uploaded." });
    }

    // Every real GLB file starts with the letters "glTF"
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length < 12 || body.toString("ascii", 0, 4) !== "glTF") {
        return res.status(400).json({ error: `${original} is not a valid GLB file.` });
    }

    const target = path.join(PUBLIC_DIR, fileName);
    // Keep a file that is already on the server so other users' copies stay the same
    if (!fs.existsSync(target)) {
        fs.writeFileSync(target, body);
    }
    res.json({ fileName });
});

// Turn upload errors (such as a file over the size limit) into a readable message
app.use((err, req, res, next) => {
    if (err.type === "entity.too.large") {
        return res.status(413).json({ error: `That file is too big (limit ${MAX_UPLOAD}).` });
    }
    console.error(err);
    res.status(500).json({ error: "The server could not save that file." });
});

// Send the scene information to every connected client
function broadcastState() {
    const payload = JSON.stringify({
        type: "state",
        sceneState: sceneState
    });

    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(payload);
        }
    });
}

// Tell everyone how many people are viewing right now
function broadcastViewers() {
    let count = 0;
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            count++;
        }
    });

    const payload = JSON.stringify({ type: "viewers", count: count });
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(payload);
        }
    });
}

// Runs whenever a browser connects
wss.on("connection", ws => {
    // Assign a role and tell this client what it is
    if (host === null) {
        makeHost(ws);
    } else {
        ws.role = "spectator";
        ws.send(JSON.stringify({ type: "role", role: "spectator" }));
    }

    // Give this client any models already loaded
    ws.send(JSON.stringify({
        type: "state",
        sceneState: sceneState
    }));

    // Everyone gets the new viewer count
    broadcastViewers();

    // Handle messages from this client
    ws.on("message", message => {
        let data;

        try {
            data = JSON.parse(message.toString());
        } catch {
            return;
        }

        // Only the host may change the scene
        if (!data || ws !== host) {
            return;
        }

        // Host clears the screen: empty the shared scene for everyone
        if (data.type === "clearScene") {
            sceneState.models = [];
            broadcastState();
            return;
        }

        if (data.type !== "loadModel") {
            return;
        }

        // Models must already exist directly inside public.
        if (typeof data.fileName !== "string" ||
            path.basename(data.fileName) !== data.fileName ||
            !data.fileName.toLowerCase().endsWith(".glb") ||
            !fs.existsSync(path.join(PUBLIC_DIR, data.fileName))) {
            ws.send(JSON.stringify({ type: "error", message: "Place this GLB file in the Public folder first." }));
            return;
        }

        const index = sceneState.models.length;
        const spacing = 10;
        const step = Math.ceil(index / 2);
        const xPos = index % 2 === 1 ? -step * spacing : step * spacing;

        sceneState.models.push({
            id: nextModelId++,   // never reused, even after the scene is cleared
            fileName: data.fileName,
            position: {
                x: xPos,
                y: 0,
                z: 0
            }
        });

        broadcastState();
    });

    // Update the viewer count, and promote a spectator if the host left
    ws.on("close", () => {
        broadcastViewers();

        if (ws !== host) {
            return;
        }

        host = null;
        hostToken = null;

        for (const client of wss.clients) {
            if (client.readyState === WebSocket.OPEN) {
                makeHost(client);
                break;
            }
        }
    });
});

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});