// Intro To WebDev Anush Aryal

/*
 * APPLICATION OVERVIEW
 * ---------------------------------------------------------
 * 1. HTML provides host controls and a canvas element.
 * 2. CSS sizes the canvas so it fills the browser window.
 * 3. BabylonJS creates a scene, camera, and light source.
 * 4. The browser connects to the server with a WebSocket.
 *    The first browser is the HOST, the rest are SPECTATORS.
 * 5. Only the host can choose a GLB model to load.
 * 6. The server shares the list of models with everyone,
 *    so every browser shows the same scene.
 * 7. BabylonJS continuously renders the scene in the canvas.
 * ---------------------------------------------------------
 */

const canvas = document.getElementById("renderCanvas");
const engine = new BABYLON.Engine(canvas, true);
const roleHeadline = document.getElementById("roleHeadline");
const hostControls = document.getElementById("hostControls");
const modelSelect = document.getElementById("modelSelect");
const loadButton = document.getElementById("loadButton");
const statusMessage = document.getElementById("statusMessage");
const fileInput = document.getElementById("glbFileInput");
const viewerCount = document.getElementById("viewerCount");

let scene;                     // global
let socket = null;             // WebSocket connection to the server
let role = null;               // "host" or "spectator"
let hostToken = null;          // given only to the host, needed to upload
const loadedIds = new Set();   // ids of models already in this scene
const loadedModels = new Map(); // id -> what BabylonJS imported, so it can be removed
let latestState = null;        // most recent state from the server
const clearButton = document.getElementById("clearButton");


const createScene = async () => {
    const scene = new BABYLON.Scene(engine); // local to function

    // -90 degs puts the camera in front of the row of models (they are spaced along x),
    // so they appear side by side instead of hiding behind each other
    let yaw = toRadians(-90.0);
    let pitch = toRadians(90.0);    // 90 degs at horizon, 0 looking up, 120 looking 30degs down
    // https://doc.babylonjs.com/typedoc/classes/BABYLON.ArcRotateCamera
    // Add a default camera
    //                                                             distance      target
    const camera = new BABYLON.ArcRotateCamera("camera", yaw, pitch, 25, new BABYLON.Vector3(0, 0, 0), scene);
    // LOCAL camera: never sent to the server, so each user views the scene their own way
    // Left-drag rotates, wheel zooms, right-drag or Ctrl + left-drag pans
    camera.attachControl(canvas, true);
    camera.wheelPrecision = 20;          // smoother zooming
    camera.panningSensibility = 100;     // faster panning
    camera.lowerRadiusLimit = 1;         // do not zoom through the target

    // Add lighting
    const light = new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene);
    light.intensity = 0.7;

    return scene;
};
// End of createScene


function toRadians(degrees) {
    return degrees * Math.PI / 180.0;
}

/*
 * MODEL LOADING WORKFLOW
 * ------------------------------------------------
 * 1. The server sends a model's file name and position.
 * 2. BabylonJS downloads the GLB from the server.
 * 3. The model is scaled to a consistent size.
 * 4. The model is centered on the position the
 *    server chose, so every browser matches.
 * ------------------------------------------------
 */
async function loadModel(model) {
    loadedIds.add(model.id);   // mark first so it is never loaded twice

    try {
        // https://doc.babylonjs.com/typedoc/functions/BABYLON.ImportMeshAsync
        const result = await
            BABYLON.SceneLoader.ImportMeshAsync(
                "",                                   // import all meshes
                "/",                                  // files are served from the site root
                encodeURIComponent(model.fileName),   // GLB file on the server
                scene);                               // Destination Babylon.js scene

        loadedModels.set(model.id, result);

        // The host may have cleared the screen while this model was still downloading
        if (!latestState.models.some(m => m.id === model.id)) {
            removeModel(model.id);
            return;
        }

        if (result.meshes && result.meshes.length > 0) {   // Verify that one or more meshes were imported
            const rootMesh = result.meshes[0];             // Use the first mesh as the root mesh
            const bounds = rootMesh.getHierarchyBoundingVectors(); // Obtain bounding box information for the model
            const size = bounds.max.subtract(bounds.min);  // Calculate the model dimensions
            const largestDimension = Math.max(size.x, size.y, size.z); // Find the largest dimension
            const scale = 5 / largestDimension;            // Calculate a scaling factor for consistent model size

            rootMesh.scaling = new BABYLON.Vector3(scale, scale, scale);
            const scaledBounds = rootMesh.getHierarchyBoundingVectors();
            const scaledSize = scaledBounds.max.subtract(scaledBounds.min);
            const center = scaledBounds.min.add(scaledSize.scale(0.5));

            const pos = model.position;
            rootMesh.position = new BABYLON.Vector3(pos.x - center.x, pos.y - center.y, pos.z - center.z);
            console.log(`Model ${model.id} (${model.fileName}) loaded at x = ${pos.x}`);
        }
    } catch (error) {                    // Handle any loading errors
        console.error("Error loading GLB file:", error);
        statusMessage.textContent = `Could not load ${model.fileName}`;
    }
}

// Take a model (meshes, animations, skeletons) out of this browser's scene
function removeModel(id) {
    const result = loadedModels.get(id);
    if (result) {
        result.animationGroups?.forEach(group => group.dispose());
        result.skeletons?.forEach(skeleton => skeleton.dispose());
        result.meshes.forEach(mesh => mesh.dispose(false, true));   // also frees materials/textures
        result.transformNodes?.forEach(node => node.dispose());
        loadedModels.delete(id);
    }
    loadedIds.delete(id);
}

// Make this browser's scene match the shared state:
// remove models that are gone (e.g. the host cleared the screen), load new ones
function applyState(sceneState) {
    latestState = sceneState;
    if (!scene) {
        return;   // the scene is still being created; applied once it is ready
    }

    const currentIds = new Set(sceneState.models.map(m => m.id));
    for (const id of [...loadedIds]) {
        if (!currentIds.has(id)) {
            removeModel(id);
        }
    }

    for (const model of sceneState.models) {
        if (!loadedIds.has(model.id)) {
            loadModel(model);
        }
    }
}

// Show the role in the headline and the controls for the host only
function setRole(newRole, token) {
    role = newRole;
    hostToken = token || null;
    roleHeadline.textContent = role === "host"
        ? "You are the HOST - choose models to load"
        : "You are a SPECTATOR - watching the host's scene";
    hostControls.style.display = role === "host" ? "block" : "none";
    if (role === "host") {
        fillModelList();   // a promoted spectator gets a fresh list too
    }
}

// Show how many people are watching
function setViewers(count) {
    viewerCount.textContent = `Viewers: ${count} (1 host, ${Math.max(count - 1, 0)} spectator${count - 1 === 1 ? "" : "s"})`;
}

// Fill the drop-down with the GLB files the server has
async function fillModelList() {
    try {
        const response = await fetch("/models");
        const files = await response.json();
        modelSelect.innerHTML = "";
        for (const file of files) {
            const option = document.createElement("option");
            option.value = file;
            option.textContent = file;
            modelSelect.appendChild(option);
        }
    } catch (error) {
        console.error("Could not get model list:", error);
    }
}

// Connect to the server (wss:// on https sites such as Render)
function connect() {
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${protocol}://${location.host}`);

    socket.addEventListener("open", () => {
        statusMessage.textContent = "";
    });

    socket.addEventListener("message", event => {
        const data = JSON.parse(event.data);

        if (data.type === "role") {
            setRole(data.role, data.token);
        } else if (data.type === "viewers") {
            setViewers(data.count);
        } else if (data.type === "state") {
            applyState(data.sceneState);
        } else if (data.type === "error") {
            statusMessage.textContent = data.message;
        }
    });

    // Reconnect if the connection drops (e.g. Render waking up)
    socket.addEventListener("close", () => {
        roleHeadline.textContent = "Not connected to the server";
        statusMessage.textContent = "Reconnecting... (on your computer: run \"npm start\" and open http://localhost:3000)";
        hostControls.style.display = "none";
        setTimeout(connect, 2000);
    });

}

// Ask the server to add a model to the shared scene (host only)
function requestModel(fileName) {
    if (role !== "host" || !fileName || !socket || socket.readyState !== WebSocket.OPEN) {
        return;
    }
    statusMessage.textContent = "";
    socket.send(JSON.stringify({ type: "loadModel", fileName: fileName }));
}

// Host clicks Load: add the model chosen in the list
loadButton.addEventListener("click", () => requestModel(modelSelect.value));

// Host clicks Clear: ask the server to empty the scene for everyone
clearButton.addEventListener("click", () => {
    if (role !== "host" || !socket || socket.readyState !== WebSocket.OPEN) {
        return;
    }
    statusMessage.textContent = "";
    socket.send(JSON.stringify({ type: "clearScene" }));
});

// Host picks a file: upload it to the server, then add it for everyone
fileInput.addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file || role !== "host") {
        return;
    }

    statusMessage.textContent = `Uploading ${file.name}...`;
    try {
        const response = await fetch(`/upload?name=${encodeURIComponent(file.name)}`, {
            method: "POST",
            headers: {
                "X-Host-Token": hostToken,
                "Content-Type": "application/octet-stream"   // label it as raw file data
            },
            body: file
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            statusMessage.textContent = result.error || `Upload failed (error ${response.status}).`;
            fileInput.value = "";
            return;
        }
        await fillModelList();          // the new file now appears in the list
        requestModel(result.fileName);
    } catch (error) {
        console.error("Upload failed:", error);
        statusMessage.textContent = "Upload failed.";
    }
    fileInput.value = "";               // allow choosing the same file again
});

//https://www.w3schools.com/js/js_function_iife.asp
// An Immediately Invoked Function Expression (IIFE)
(async () => {
    scene = await createScene();
    if (latestState) {
        applyState(latestState);   // load anything that arrived while the scene was being made
    }
})();

/*
 * The page only works when server.js serves it (npm start, or Render).
 * Opening the file directly or through VS Code Live Server gives no
 * model list, no host/spectator roles and no shared scene, so:
 *   - if server.js is running on this computer, go to it
 *   - otherwise explain how to start it
 */
const LOCAL_SERVER = "http://localhost:3000";

async function startApp() {
    // Is this page coming from server.js? Only server.js has /models
    if (location.protocol !== "file:") {
        try {
            const response = await fetch("/models");
            if (response.ok && Array.isArray(await response.json())) {
                connect();
                return;
            }
        } catch (error) {
            // not server.js - checked below
        }
    }

    // Wrong server (Live Server or a double-clicked file): try the real one
    try {
        await fetch(`${LOCAL_SERVER}/models`, { mode: "no-cors" });
        location.href = LOCAL_SERVER;   // server.js is running - go there
    } catch (error) {
        roleHeadline.textContent = "Not connected to the server";
        statusMessage.textContent =
            "Live Server cannot run this project. In the project folder run \"npm start\", " +
            "then open " + LOCAL_SERVER;
    }
}

startApp();

// Run the engine
engine.runRenderLoop(() => {    // Start BabylonJS's continuous render loop
    if (scene) {
        scene.render();         // Render one frame of the scene
    }
});

// Resize the engine on window resize
window.addEventListener("resize", () => {   // Execute when the browser window changes size
    engine.resize();                        // Resize the rendering engine to match the canvas
});
