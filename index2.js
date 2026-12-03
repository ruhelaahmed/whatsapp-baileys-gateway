const express = require("express");
const cors = require("cors");
const { create } = require("venom-bot");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = 3001;
app.use(cors());
app.use(express.json());

// Store multiple client instances
const clients = {};
const clientStatuses = {};
const sessionQrCodes = {};

// Create tokens directory if it doesn't exist
const tokensDir = path.join(__dirname, "tokens");
if (!fs.existsSync(tokensDir)) {
  fs.mkdirSync(tokensDir);
}

// Start a new WhatsApp session based on user ID
app.post("/start-session", async (req, res) => {
  try {
    const { userId } = req.body;

    if (!userId) {
      return res.status(400).json({ error: "User ID is required" });
    }

    // Use the user ID directly as the session ID
    const sessionId = `session_${userId}`;

    // Check if session already exists
    if (clients[sessionId]) {
      console.log(`📱 Session ${sessionId} already exists, returning status`);
      return res.json({
        sessionId,
        status: clientStatuses[sessionId],
        message: "Session already exists",
        qr: sessionQrCodes[sessionId], // Return QR code if available
        isConnected:
          clientStatuses[sessionId] === "connected" ||
          clientStatuses[sessionId] === "isLogged",
      });
    }

    console.log(`🆕 Creating new session for user ID: ${userId}`);
    let qrSent = false;

    // Create folder for this session's tokens
    const sessionTokenDir = path.join(tokensDir, sessionId);
    if (!fs.existsSync(sessionTokenDir)) {
      fs.mkdirSync(sessionTokenDir, { recursive: true });
    }

    create(
      sessionId, // Use the user ID as session name
      (base64Qrimg, asciiQR, attempts, urlCode) => {
        console.log(`📲 QR Code generated for session: ${sessionId}`);
        sessionQrCodes[sessionId] = base64Qrimg;

        if (!qrSent) {
          qrSent = true;
          res.json({
            sessionId,
            qr: base64Qrimg,
            status: "qr_generated",
            isConnected: false,
          });
        }
      },
      (statusSession) => {
        console.log(`📶 Session status for ${sessionId}:`, statusSession);
        clientStatuses[sessionId] = statusSession;

        if (statusSession === "isLogged" && !qrSent && !res.headersSent) {
          res.json({
            sessionId,
            message: "Already logged in",
            status: statusSession,
            isConnected: true,
          });
        }
      },
      {
        headless: true,
        useChrome: true,
        logQR: false,
        disableWelcome: true,
        folderNameToken: sessionTokenDir,
        debug: false,
        multidevice: true,
      }
    )
      .then((client) => {
        clients[sessionId] = client;
        clientStatuses[sessionId] = "connected";
        console.log(`✅ Client connected for session: ${sessionId}`);
      })
      .catch((err) => {
        console.error(`❌ Venom session error for ${sessionId}:`, err);
        if (!res.headersSent) {
          res.status(500).json({ error: "Session creation failed" });
        }
      });
  } catch (err) {
    console.error("❌ Internal error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal error" });
    }
  }
});

// Get session status
app.get("/status/:sessionId", (req, res) => {
  const { sessionId } = req.params;

  if (!sessionId) {
    return res.status(400).json({ error: "Session ID is required" });
  }

  const status = clientStatuses[sessionId] || "not_found";
  const qr = sessionQrCodes[sessionId] || "";

  res.json({
    sessionId,
    status,
    qr,
    isConnected: status === "connected" || status === "isLogged",
  });
});

// List all active sessions
app.get("/sessions", (req, res) => {
  const activeSessions = Object.keys(clients).map((sessionId) => ({
    sessionId,
    status: clientStatuses[sessionId] || "unknown",
    isConnected:
      clientStatuses[sessionId] === "connected" ||
      clientStatuses[sessionId] === "isLogged",
  }));

  res.json({ sessions: activeSessions });
});

// Send a message using a specific session
app.post("/send-message", async (req, res) => {
  const { sessionId, number, message } = req.body;

  if (!sessionId) {
    return res.status(400).json({ error: "Session ID is required" });
  }

  if (!clients[sessionId]) {
    return res
      .status(404)
      .json({ error: "Session not found or not connected" });
  }

  try {
    const fullNumber = number.includes("@c.us") ? number : `${number}@c.us`;
    await clients[sessionId].sendText(fullNumber, message);
    res.json({ success: true });
  } catch (err) {
    console.error(`❌ Send error for session ${sessionId}:`, err);
    res.status(500).json({ error: "Failed to send message" });
  }
});

// Close a specific session
app.post("/close-session", async (req, res) => {
  const { sessionId } = req.body;

  if (!sessionId || !clients[sessionId]) {
    return res.status(404).json({ error: "Session not found" });
  }

  try {
    await clients[sessionId].close();
    delete clients[sessionId];
    delete clientStatuses[sessionId];
    delete sessionQrCodes[sessionId];

    res.json({ success: true, message: "Session closed successfully" });
  } catch (err) {
    console.error(`❌ Close session error for ${sessionId}:`, err);
    res.status(500).json({ error: "Failed to close session" });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
