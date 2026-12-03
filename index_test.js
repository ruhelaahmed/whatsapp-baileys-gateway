const express = require("express");
const cors = require("cors");
const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
} = require("@whiskeysockets/baileys");
const { Boom } = require("@hapi/boom");
const pino = require("pino");
const path = require("path");
const fs = require("fs");
const QRCode = require("qrcode");

const app = express();
const PORT = 3001;
app.use(cors());
app.use(express.json());

// Store multiple client instances
const clients = {};
const clientStatuses = {};
const sessionQrCodes = {};
const sessionTimestamps = {};
const reconnectionAttempts = {}; // Track reconnection attempts

// Create auth_info directory if it doesn't exist
const authDir = path.join(__dirname, "auth_info");
if (!fs.existsSync(authDir)) {
  fs.mkdirSync(authDir);
}

// Logger with minimal output
const logger = pino({ level: "silent" });

// Helper function to check if a client is still connected
async function isClientConnected(client) {
  try {
    if (!client || !client.ws) return false;
    return client.ws.readyState === client.ws.OPEN;
  } catch (err) {
    console.log("Connection check failed:", err.message);
    return false;
  }
}

// Generate QR code as base64 image
async function generateQRCode(qr) {
  try {
    const qrImage = await QRCode.toDataURL(qr, {
      errorCorrectionLevel: "M",
      type: "image/png",
      quality: 0.92,
      margin: 1,
      color: {
        dark: "#000000",
        light: "#FFFFFF",
      },
    });
    return qrImage;
  } catch (err) {
    console.error("Error generating QR code:", err);
    return null;
  }
}

// AUTO-RECONNECTION FUNCTION - This is the key fix
async function attemptReconnection(sessionId, maxAttempts = 3) {
  if (!reconnectionAttempts[sessionId]) {
    reconnectionAttempts[sessionId] = 0;
  }

  if (reconnectionAttempts[sessionId] >= maxAttempts) {
    console.log(`❌ Max reconnection attempts reached for ${sessionId}`);
    clientStatuses[sessionId] = "failed_reconnection";
    return false;
  }

  reconnectionAttempts[sessionId]++;
  console.log(
    `🔄 Attempting reconnection for ${sessionId} (attempt ${reconnectionAttempts[sessionId]}/${maxAttempts})`
  );

  try {
    clientStatuses[sessionId] = "reconnecting";

    // Clean up old client if exists
    if (clients[sessionId]) {
      try {
        clients[sessionId].end();
      } catch (err) {
        console.log("Error closing old client:", err.message);
      }
    }

    // Create new client instance
    const success = await createBaileysClient(sessionId);

    if (success) {
      console.log(`✅ Successfully reconnected ${sessionId}`);
      reconnectionAttempts[sessionId] = 0; // Reset attempts on success
      return true;
    } else {
      throw new Error("Failed to create new client");
    }
  } catch (err) {
    console.error(`❌ Reconnection failed for ${sessionId}:`, err);
    clientStatuses[sessionId] = "reconnection_failed";

    // Try again after delay
    setTimeout(() => {
      if (reconnectionAttempts[sessionId] < maxAttempts) {
        attemptReconnection(sessionId, maxAttempts);
      }
    }, 30000); // Wait 30 seconds before retry

    return false;
  }
}

// Create Baileys WhatsApp client
async function createBaileysClient(sessionId) {
  try {
    const sessionAuthDir = path.join(authDir, sessionId);
    if (!fs.existsSync(sessionAuthDir)) {
      fs.mkdirSync(sessionAuthDir, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionAuthDir);
    const { version, isLatest } = await fetchLatestBaileysVersion();

    const client = makeWASocket({
      version,
      logger,
      printQRInTerminal: false,
      auth: state,
      browser: ["WhatsApp Web", "Chrome", "4.0.0"],
      generateHighQualityLinkPreview: true,
      syncFullHistory: false,
      markOnlineOnConnect: true,
    });

    clients[sessionId] = client;

    // Handle connection updates
    client.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;

      console.log(`📶 Connection update for ${sessionId}:`, connection);

      if (qr) {
        console.log(`📲 QR Code generated for session: ${sessionId}`);
        console.log("QR Code data:", qr); // Debug log
        const qrImage = await generateQRCode(qr);
        if (qrImage) {
          sessionQrCodes[sessionId] = qrImage;
          clientStatuses[sessionId] = "qr_generated";
        } else {
          console.error("Failed to generate QR code image");
          clientStatuses[sessionId] = "qr_error";
        }
      }

      if (connection === "close") {
        const shouldReconnect =
          lastDisconnect?.error?.output?.statusCode !==
          DisconnectReason.loggedOut;
        const statusCode = lastDisconnect?.error?.output?.statusCode;

        console.log(
          `🔌 Connection closed for ${sessionId}. Status code: ${statusCode}`
        );

        if (shouldReconnect) {
          console.log(
            `🔌 WhatsApp disconnected for session ${sessionId}, starting auto-reconnection...`
          );
          clientStatuses[sessionId] = "DISCONNECTED";

          // Wait a bit then attempt reconnection
          setTimeout(() => {
            attemptReconnection(sessionId);
          }, 5000); // Wait 5 seconds before reconnection attempt
        } else {
          console.log(`🚪 Session ${sessionId} logged out`);
          clientStatuses[sessionId] = "logged_out";
          await cleanupSession(sessionId, "logged out", true);
        }
      } else if (connection === "open") {
        console.log(`✅ WhatsApp connected for session: ${sessionId}`);
        clientStatuses[sessionId] = "connected";
        reconnectionAttempts[sessionId] = 0; // Reset attempts on success
        delete sessionQrCodes[sessionId]; // Clear QR code on successful connection
      }
    });

    // Save credentials on update
    client.ev.on("creds.update", saveCreds);

    // Handle messages (optional - for logging)
    client.ev.on("messages.upsert", async (messageUpdate) => {
      const messages = messageUpdate.messages;
      for (const message of messages) {
        if (!message.key.fromMe && messageUpdate.type === "notify") {
          console.log(
            `📨 Message received in ${sessionId}:`,
            message.key.remoteJid
          );
        }
      }
    });

    return true;
  } catch (err) {
    console.error(`❌ Error creating Baileys client for ${sessionId}:`, err);
    clientStatuses[sessionId] = "creation_failed";
    return false;
  }
}

// PERIODIC HEALTH CHECK AND AUTO-RECONNECTION
setInterval(async () => {
  console.log("🏥 Running periodic health check...");

  for (const sessionId of Object.keys(clients)) {
    try {
      const client = clients[sessionId];
      const isConnected = await isClientConnected(client);

      if (
        !isConnected &&
        clientStatuses[sessionId] !== "reconnecting" &&
        clientStatuses[sessionId] !== "qr_generated"
      ) {
        console.log(
          `🚨 Session ${sessionId} is not connected, attempting reconnection...`
        );
        attemptReconnection(sessionId);
      }
    } catch (err) {
      console.error(`❌ Health check failed for ${sessionId}:`, err);
      if (clientStatuses[sessionId] !== "reconnecting") {
        attemptReconnection(sessionId);
      }
    }
  }
}, 5 * 60 * 1000); // Check every 5 minutes

// Helper function to clean up a session completely
async function cleanupSession(
  sessionId,
  reason = "cleanup",
  forceCleanup = false
) {
  console.log(
    `🧹 Cleanup requested for session ${sessionId} - Reason: ${reason}`
  );

  if (!forceCleanup && reason !== "session creation error") {
    console.log(
      `🛡️ Cleanup blocked for session ${sessionId} - Sessions persist until manually closed`
    );
    return;
  }

  try {
    if (clients[sessionId]) {
      try {
        clients[sessionId].end();
        console.log(`🚪 Closed client for session: ${sessionId}`);
      } catch (err) {
        console.warn(`⚠️ Error closing client for ${sessionId}:`, err.message);
      }
    }

    if (forceCleanup) {
      const sessionAuthDir = path.join(authDir, sessionId);
      if (fs.existsSync(sessionAuthDir)) {
        fs.rmSync(sessionAuthDir, { recursive: true, force: true });
        console.log(`🗑️ Removed auth directory for session: ${sessionId}`);
      }
    }

    clientStatuses[sessionId] = "disconnected";
    delete clients[sessionId];
    delete sessionQrCodes[sessionId];
    delete sessionTimestamps[sessionId];
    delete reconnectionAttempts[sessionId]; // Clean up reconnection attempts

    console.log(`✅ Successfully cleaned up session: ${sessionId}`);
  } catch (err) {
    console.error(`❌ Error during cleanup for ${sessionId}:`, err);
  }
}

// Start a new WhatsApp session based on user ID
app.post("/start-session", async (req, res) => {
  try {
    const { userId } = req.body;

    if (!userId) {
      return res.status(400).json({ error: "User ID is required" });
    }

    const sessionId = `session_${userId}`;

    // Reset reconnection attempts for this session
    reconnectionAttempts[sessionId] = 0;

    // Check if session exists
    if (clients[sessionId]) {
      const currentStatus = clientStatuses[sessionId];

      if (currentStatus === "connected") {
        console.log(`📱 Session ${sessionId} already active, returning status`);
        return res.json({
          sessionId,
          status: currentStatus,
          message: "Session already active",
          qr: sessionQrCodes[sessionId],
          isConnected: true,
        });
      }

      // If session exists but not connected, try reconnection
      console.log(
        `📱 Session ${sessionId} exists but not connected, attempting reconnection`
      );
      attemptReconnection(sessionId);

      return res.json({
        sessionId,
        status: "reconnecting",
        message: "Session exists - attempting reconnection",
        qr: sessionQrCodes[sessionId],
        isConnected: false,
      });
    }

    console.log(`🆕 Creating new session for user ID: ${userId}`);
    sessionTimestamps[sessionId] = Date.now();
    clientStatuses[sessionId] = "creating";

    const success = await createBaileysClient(sessionId);

    if (success) {
      // Wait a moment for QR generation or connection
      setTimeout(() => {
        if (!res.headersSent) {
          const currentStatus = clientStatuses[sessionId];
          const qrCode = sessionQrCodes[sessionId];

          res.json({
            sessionId,
            status: currentStatus,
            qr: qrCode,
            message:
              currentStatus === "connected"
                ? "Session connected successfully"
                : "Session created - scan QR code",
            isConnected: currentStatus === "connected",
          });
        }
      }, 3000); // Increased timeout for better QR generation
    } else {
      await cleanupSession(sessionId, "session creation error", true);

      if (!res.headersSent) {
        res.status(500).json({ error: "Session creation failed" });
      }
    }
  } catch (err) {
    console.error("❌ Internal error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal error" });
    }
  }
});

// IMPROVED Get session status with reconnection info
app.get("/status/:sessionId", (req, res) => {
  const { sessionId } = req.params;

  if (!sessionId) {
    return res.status(400).json({ error: "Session ID is required" });
  }

  const status = clientStatuses[sessionId] || "not_found";
  const qr = sessionQrCodes[sessionId] || "";
  const attempts = reconnectionAttempts[sessionId] || 0;

  res.json({
    sessionId,
    status,
    qr,
    isConnected: status === "connected",
    reconnectionAttempts: attempts,
    isReconnecting: status === "reconnecting",
  });
});

// List all active sessions
app.get("/sessions", (req, res) => {
  const activeSessions = Object.keys(clients).map((sessionId) => ({
    sessionId,
    status: clientStatuses[sessionId] || "unknown",
    isConnected: clientStatuses[sessionId] === "connected",
    reconnectionAttempts: reconnectionAttempts[sessionId] || 0,
    isReconnecting: clientStatuses[sessionId] === "reconnecting",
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
    // Check if client is connected before sending
    const isConnected = await isClientConnected(clients[sessionId]);
    if (!isConnected) {
      // Trigger reconnection
      attemptReconnection(sessionId);
      return res.status(503).json({
        error:
          "Session disconnected, attempting reconnection. Please try again in a moment.",
      });
    }

    const client = clients[sessionId];
    const fullNumber = number.includes("@s.whatsapp.net")
      ? number
      : `${number}@s.whatsapp.net`;

    await client.sendMessage(fullNumber, { text: message });
    res.json({ success: true });
  } catch (err) {
    console.error(`❌ Send error for session ${sessionId}:`, err);

    // If sending fails, try reconnection
    attemptReconnection(sessionId);

    res.status(500).json({
      error: "Failed to send message, attempting reconnection",
    });
  }
});

// MANUAL RECONNECTION endpoint
app.post("/reconnect-session", async (req, res) => {
  const { sessionId } = req.body;

  if (!sessionId) {
    return res.status(400).json({ error: "Session ID is required" });
  }

  try {
    // Reset reconnection attempts
    reconnectionAttempts[sessionId] = 0;

    const success = await attemptReconnection(sessionId);

    res.json({
      success,
      message: success ? "Reconnection initiated" : "Reconnection failed",
      status: clientStatuses[sessionId],
    });
  } catch (err) {
    console.error(`❌ Manual reconnection error for ${sessionId}:`, err);
    res.status(500).json({ error: "Reconnection attempt failed" });
  }
});

// Close a specific session
app.post("/close-session", async (req, res) => {
  const { sessionId } = req.body;

  if (!sessionId || !clients[sessionId]) {
    return res.status(404).json({ error: "Session not found" });
  }

  try {
    const client = clients[sessionId];
    const isConnected = await isClientConnected(client);

    if (isConnected) {
      try {
        await client.logout();
        console.log(`🔒 Logged out from WhatsApp for session: ${sessionId}`);
      } catch (logoutErr) {
        console.warn(
          `⚠️ Logout failed for session ${sessionId}:`,
          logoutErr.message
        );
      }
    }

    await cleanupSession(sessionId, "manual close", true);

    res.json({
      success: true,
      message: "Session closed successfully",
      isConnected: false,
    });
  } catch (err) {
    console.error(`❌ Close session error for ${sessionId}:`, err);
    await cleanupSession(sessionId, "error cleanup", true);

    res.status(500).json({
      error: "Error during session close, resources have been cleaned up",
      success: true,
      isConnected: false,
    });
  }
});

// Enhanced health check endpoint
app.get("/health-check", async (req, res) => {
  const healthReport = {};

  for (const sessionId of Object.keys(clients)) {
    try {
      const client = clients[sessionId];
      const isConnected = await isClientConnected(client);
      healthReport[sessionId] = {
        status: clientStatuses[sessionId],
        isConnected: isConnected,
        timestamp: sessionTimestamps[sessionId],
        age: sessionTimestamps[sessionId]
          ? Date.now() - sessionTimestamps[sessionId]
          : 0,
        reconnectionAttempts: reconnectionAttempts[sessionId] || 0,
      };
    } catch (err) {
      healthReport[sessionId] = {
        status: "error",
        error: err.message,
        timestamp: sessionTimestamps[sessionId],
        reconnectionAttempts: reconnectionAttempts[sessionId] || 0,
      };
    }
  }

  res.json({
    totalSessions: Object.keys(clients).length,
    sessions: healthReport,
  });
});

app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
  console.log(`🔄 Auto-reconnection enabled for persistent sessions`);
  console.log(`📱 Using Baileys WhatsApp Web API`);
});
