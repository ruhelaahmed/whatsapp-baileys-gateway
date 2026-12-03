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
const sessionTimestamps = {};
const reconnectionAttempts = {}; // Track reconnection attempts

// Create tokens directory if it doesn't exist
const tokensDir = path.join(__dirname, "tokens");
if (!fs.existsSync(tokensDir)) {
  fs.mkdirSync(tokensDir);
}

// Helper function to check if a client is still connected
async function isClientConnected(client) {
  try {
    const state = await client.getConnectionState();
    return state === "CONNECTED";
  } catch (err) {
    console.log("Connection check failed:", err.message);
    return false;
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
        await clients[sessionId].close();
      } catch (err) {
        console.log("Error closing old client:", err.message);
      }
    }

    const sessionTokenDir = path.join(tokensDir, sessionId);

    // Create new client instance
    const client = await create(
      sessionId,
      (base64Qrimg, asciiQR, attempts, urlCode) => {
        console.log(
          `📲 QR Code for reconnection ${sessionId} (attempt: ${attempts})`
        );
        sessionQrCodes[sessionId] = base64Qrimg;
        clientStatuses[sessionId] = "qr_generated";
      },
      (statusSession) => {
        console.log(`📶 Reconnection status for ${sessionId}:`, statusSession);
        clientStatuses[sessionId] = statusSession;

        if (statusSession === "isLogged") {
          console.log(`✅ Successfully reconnected ${sessionId}`);
          reconnectionAttempts[sessionId] = 0; // Reset attempts on success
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
        browserArgs: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-accelerated-2d-canvas",
          "--no-first-run",
          "--no-zygote",
          "--disable-gpu",
        ],
      }
    );

    clients[sessionId] = client;
    clientStatuses[sessionId] = "connected";

    // Setup disconnect listener for the new client
    setupDisconnectListener(client, sessionId);

    return true;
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

// IMPROVED disconnect listener with auto-reconnection
function setupDisconnectListener(client, sessionId) {
  if (!client || !sessionId) return;

  client.onStateChange((state) => {
    console.log(`📱 State changed for session ${sessionId}: ${state}`);
    clientStatuses[sessionId] = state;

    // Auto-reconnect on disconnect
    if (state === "DISCONNECTED" || state === "UNPAIRED") {
      console.log(
        `🔌 WhatsApp disconnected for session ${sessionId}, starting auto-reconnection...`
      );

      // Wait a bit then attempt reconnection
      setTimeout(() => {
        attemptReconnection(sessionId);
      }, 5000); // Wait 5 seconds before reconnection attempt
    }
  });

  // Also listen for other connection events
  client.onStreamChange((state) => {
    console.log(`🌊 Stream changed for session ${sessionId}: ${state}`);

    if (state === "DISCONNECTED") {
      setTimeout(() => {
        attemptReconnection(sessionId);
      }, 5000);
    }
  });
}

// PERIODIC HEALTH CHECK AND AUTO-RECONNECTION
setInterval(async () => {
  console.log("🏥 Running periodic health check...");

  for (const sessionId of Object.keys(clients)) {
    try {
      const client = clients[sessionId];
      const isConnected = await isClientConnected(client);

      if (!isConnected && clientStatuses[sessionId] !== "reconnecting") {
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
        await clients[sessionId].close();
        console.log(`🚪 Closed client for session: ${sessionId}`);
      } catch (err) {
        console.warn(`⚠️ Error closing client for ${sessionId}:`, err.message);
      }
    }

    if (forceCleanup) {
      const sessionTokenDir = path.join(tokensDir, sessionId);
      if (fs.existsSync(sessionTokenDir)) {
        fs.rmSync(sessionTokenDir, { recursive: true, force: true });
        console.log(`🗑️ Removed token directory for session: ${sessionId}`);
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

      if (currentStatus === "connected" || currentStatus === "isLogged") {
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
    let qrSent = false;

    const sessionTokenDir = path.join(tokensDir, sessionId);
    if (!fs.existsSync(sessionTokenDir)) {
      fs.mkdirSync(sessionTokenDir, { recursive: true });
    }

    create(
      sessionId,
      (base64Qrimg, asciiQR, attempts, urlCode) => {
        console.log(
          `📲 QR Code generated for session: ${sessionId} (attempt: ${attempts})`
        );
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
        browserArgs: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-accelerated-2d-canvas",
          "--no-first-run",
          "--no-zygote",
          "--disable-gpu",
        ],
      }
    )
      .then((client) => {
        clients[sessionId] = client;
        clientStatuses[sessionId] = "connected";
        console.log(`✅ Client connected for session: ${sessionId}`);

        setupDisconnectListener(client, sessionId);
      })
      .catch((err) => {
        console.error(`❌ Venom session error for ${sessionId}:`, err);
        cleanupSession(sessionId, "session creation error", true);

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
    isConnected: status === "connected" || status === "isLogged",
    reconnectionAttempts: attempts,
    isReconnecting: status === "reconnecting",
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

    const fullNumber = number.includes("@c.us") ? number : `${number}@c.us`;
    await clients[sessionId].sendText(fullNumber, message);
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
    const isConnected = await isClientConnected(clients[sessionId]);

    if (isConnected) {
      try {
        await clients[sessionId].logout();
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
});
