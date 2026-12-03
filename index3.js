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
const sessionTimestamps = {}; // Track when sessions were created
const keepAliveIntervals = {}; // Presence/connection keep-alive per session

// Create tokens directory if it doesn't exist
const tokensDir = path.join(__dirname, "tokens");
if (!fs.existsSync(tokensDir)) {
  fs.mkdirSync(tokensDir);
}

// Helper function to check if a client is still connected
async function isClientConnected(client) {
  try {
    // Try a simple operation that would fail if the connection is broken
    // We'll use getConnectionState which should be available in venom-bot
    const state = await client.getConnectionState();
    return state === "CONNECTED";
  } catch (err) {
    console.log("Connection check failed, assuming disconnected:", err.message);
    return false;
  }
}

// Helper function to clean up a session completely
async function cleanupSession(sessionId, reason = "cleanup") {
  console.log(`🧹 Cleaning up session ${sessionId} - Reason: ${reason}`);

  try {
    // Close client if it exists
    if (clients[sessionId]) {
      try {
        await clients[sessionId].close();
        console.log(`🚪 Closed client for session: ${sessionId}`);
      } catch (err) {
        console.warn(`⚠️ Error closing client for ${sessionId}:`, err.message);
      }
    }

    // Clean up token directory
    const sessionTokenDir = path.join(tokensDir, sessionId);
    if (fs.existsSync(sessionTokenDir)) {
      fs.rmSync(sessionTokenDir, { recursive: true, force: true });
      console.log(`🗑️ Removed token directory for session: ${sessionId}`);
    }

    // Update statuses and clean up
    clientStatuses[sessionId] = "disconnected";
    delete clients[sessionId];
    delete sessionQrCodes[sessionId];
    delete sessionTimestamps[sessionId];

    console.log(`✅ Successfully cleaned up session: ${sessionId}`);
  } catch (err) {
    console.error(`❌ Error during cleanup for ${sessionId}:`, err);
  }
}

// Check if session is stale (not connected after 5 minutes)
function isSessionStale(sessionId) {
  const timestamp = sessionTimestamps[sessionId];
  const status = clientStatuses[sessionId];

  if (!timestamp) return false;

  // If session is older than 5 minutes and not connected/logged, consider it stale
  const fiveMinutes = 5 * 60 * 1000;
  const isOld = Date.now() - timestamp > fiveMinutes;
  const isNotConnected = status !== "connected" && status !== "isLogged";

  return isOld && isNotConnected;
}

// Setup disconnect listener for a client
function setupDisconnectListener(client, sessionId) {
  if (!client || !sessionId) return;

  // Listen for disconnect events from venom-bot
  client.onStateChange((state) => {
    console.log(`📱 State changed for session ${sessionId}: ${state}`);

    // Update the client status
    clientStatuses[sessionId] = state;

    // If disconnected from the phone, clean up the session
    if (state === "DISCONNECTED") {
      console.log(
        `🔌 WhatsApp disconnected for session ${sessionId}, cleaning up...`
      );
      // Stop keep-alive if running
      if (keepAliveIntervals[sessionId]) {
        clearInterval(keepAliveIntervals[sessionId]);
        delete keepAliveIntervals[sessionId];
      }
      cleanupSession(sessionId, "WhatsApp disconnected");
    }
  });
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

    // Check if session exists and is stale
    if (clients[sessionId]) {
      const currentStatus = clientStatuses[sessionId];

      // If session is connected or logged in, return existing session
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

      // If session is stale (QR not scanned for too long), clean it up
      if (isSessionStale(sessionId)) {
        console.log(`⏰ Session ${sessionId} is stale, cleaning up...`);
        await cleanupSession(sessionId, "stale session");
      } else {
        // Session exists but not stale, return current QR if available
        console.log(`📱 Session ${sessionId} exists, returning current QR`);
        return res.json({
          sessionId,
          status: currentStatus,
          message: "Session in progress",
          qr: sessionQrCodes[sessionId],
          isConnected: false,
        });
      }
    }

    console.log(`🆕 Creating new session for user ID: ${userId}`);
    sessionTimestamps[sessionId] = Date.now(); // Track creation time
    let qrSent = false;

    // Create folder for this session's tokens
    const sessionTokenDir = path.join(tokensDir, sessionId);
    if (!fs.existsSync(sessionTokenDir)) {
      fs.mkdirSync(sessionTokenDir, { recursive: true });
    }

    create(
      sessionId, // Use the user ID as session name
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
      }
    )
      .then((client) => {
        clients[sessionId] = client;
        clientStatuses[sessionId] = "connected";
        console.log(`✅ Client connected for session: ${sessionId}`);

        // Set up disconnect listener for this client
        setupDisconnectListener(client, sessionId);

        // Start keep-alive to prevent idle disconnects
        if (keepAliveIntervals[sessionId]) {
          clearInterval(keepAliveIntervals[sessionId]);
        }
        keepAliveIntervals[sessionId] = setInterval(async () => {
          try {
            await clients[sessionId]?.getConnectionState();
          } catch (err) {
            console.warn(
              `⚠️ Keep-alive check failed for ${sessionId}:`,
              err?.message || err
            );
          }
        }, 5 * 60 * 1000); // every 5 minutes
      })
      .catch((err) => {
        console.error(`❌ Venom session error for ${sessionId}:`, err);

        // Clean up on error
        cleanupSession(sessionId, "session creation error");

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
    // Check if client is still connected before attempting logout
    const isConnected = await isClientConnected(clients[sessionId]);

    if (isConnected) {
      // Only attempt logout if the client is still connected
      try {
        await clients[sessionId].logout();
        console.log(`🔒 Logged out from WhatsApp for session: ${sessionId}`);
      } catch (logoutErr) {
        console.warn(
          `⚠️ Logout failed for session ${sessionId}, proceeding with close:`,
          logoutErr.message
        );
        // Continue with closing even if logout fails
      }
    } else {
      console.log(`ℹ️ Session ${sessionId} already disconnected from WhatsApp`);
    }

    // Use the cleanup function
    await cleanupSession(sessionId, "manual close");

    res.json({
      success: true,
      message: "Session closed successfully",
      isConnected: false,
    });
  } catch (err) {
    console.error(`❌ Close session error for ${sessionId}:`, err);

    // If we hit an error, still clean up as best we can
    await cleanupSession(sessionId, "error cleanup");

    res.status(500).json({
      error: "Error during session close, resources have been cleaned up",
      success: true,
      isConnected: false,
    });
  }
});

// Add cleanup endpoint for stale sessions (optional - can be called manually or by cron)
app.post("/cleanup-stale-sessions", async (req, res) => {
  try {
    const staleSessions = [];

    for (const sessionId of Object.keys(clients)) {
      if (isSessionStale(sessionId)) {
        staleSessions.push(sessionId);
        await cleanupSession(sessionId, "bulk stale cleanup");
      }
    }

    res.json({
      success: true,
      message: `Cleaned up ${staleSessions.length} stale sessions`,
      cleanedSessions: staleSessions,
    });
  } catch (err) {
    console.error("❌ Error during bulk cleanup:", err);
    res.status(500).json({ error: "Bulk cleanup failed" });
  }
});

// Auto cleanup stale sessions every 10 minutes
setInterval(async () => {
  console.log("🔄 Running automatic stale session cleanup...");

  for (const sessionId of Object.keys(clients)) {
    if (isSessionStale(sessionId)) {
      console.log(`⏰ Auto-cleaning stale session: ${sessionId}`);
      await cleanupSession(sessionId, "auto cleanup");
    }
  }
}, 10 * 60 * 1000); // 10 minutes

app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
