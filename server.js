// const express = require("express");
// const bodyParser = require("body-parser");
// const cors = require("cors");
// const venom = require("venom-bot");
// const fs = require("fs");
// const path = require("path");

// const app = express();
// app.use(cors());
// app.use(bodyParser.json());

// const sessions = {};
// const sessionsDir = path.join(__dirname, "sessions");
// if (!fs.existsSync(sessionsDir)) {
//   fs.mkdirSync(sessionsDir);
// }

// // Start a new session and generate QR code
// app.post("/create-session", async (req, res) => {
//   try {
//     const sessionName = req.body.sessionName || "default-session";

//     // Check if session already exists and is connected
//     if (sessions[sessionName] && sessions[sessionName].client) {
//       try {
//         const isConnected = await sessions[sessionName].client.isConnected();
//         if (isConnected) {
//           return res.status(200).json({
//             success: true,
//             message: "Session already connected",
//             sessionName,
//             status: "CONNECTED",
//           });
//         }
//       } catch (error) {
//         console.log(`Error checking connection: ${error.message}`);
//         // If checking connection fails, try to close it and create a new one
//         try {
//           if (sessions[sessionName].client) {
//             await sessions[sessionName].client.close();
//           }
//         } catch (closeError) {
//           console.error("Error closing session:", closeError);
//         }
//       }
//     }

//     // Initialize or reset session object
//     if (!sessions[sessionName]) {
//       sessions[sessionName] = {
//         client: null,
//         qrCode: null,
//         status: "INITIALIZING",
//       };
//     } else {
//       sessions[sessionName].status = "INITIALIZING";
//       sessions[sessionName].qrCode = null;
//     }

//     console.log(`Starting session: ${sessionName}`);

//     // Create Venom client
//     venom
//       .create(
//         sessionName,
//         (base64Qrimg) => {
//           // QR Code callback
//           sessions[sessionName].qrCode = base64Qrimg;
//           sessions[sessionName].status = "WAITING_SCAN";
//           console.log(`QR Code generated for session: ${sessionName}`);
//         },
//         (statusSession) => {
//           // Status change callback
//           console.log(`Status for session ${sessionName}:`, statusSession);

//           // Update session status
//           if (statusSession === "qrReadSuccess") {
//             sessions[sessionName].status = "QR_SCANNED";
//           } else if (statusSession === "isLogged") {
//             sessions[sessionName].status = "CONNECTED";
//             sessions[sessionName].qrCode = null; // Clear QR code once connected
//           } else if (
//             statusSession === "browserClose" ||
//             statusSession === "qrReadFail" ||
//             statusSession === "autocloseCalled"
//           ) {
//             sessions[sessionName].status = "DISCONNECTED";
//           }
//         },
//         {
//           headless: true,
//           multidevice: true,
//           useChrome: true,
//           logQR: true,
//           disableWelcome: true,
//           updatesLog: true,
//           autoClose: 90000, // 90 seconds to scan QR
//           createPathFileToken: true,
//           waitForLogin: false,
//           folderNameToken: sessionsDir,
//         }
//       )
//       .then((client) => {
//         sessions[sessionName].client = client;
//         console.log(`Session ${sessionName} client created successfully`);
//       })
//       .catch((error) => {
//         console.error(`Error creating session ${sessionName}:`, error);
//         sessions[sessionName].status = "ERROR";
//       });

//     // Return initial status immediately
//     res.status(200).json({
//       success: true,
//       message: "Session initialization started",
//       sessionName,
//       status: sessions[sessionName].status,
//     });
//   } catch (error) {
//     console.error("Error starting session:", error);
//     res.status(500).json({
//       success: false,
//       error: error.message,
//     });
//   }
// });

// // Get QR code and session status
// app.get("/session-status", (req, res) => {
//   const sessionName = req.query.sessionName || "default-session";

//   if (!sessions[sessionName]) {
//     return res.status(404).json({
//       success: false,
//       message: "Session not found. Initialize it first.",
//     });
//   }

//   // Return current session status and QR code if available
//   const sessionData = {
//     success: true,
//     status: sessions[sessionName].status,
//     sessionName,
//   };

//   if (sessions[sessionName].qrCode) {
//     sessionData.qrCode = sessions[sessionName].qrCode;
//   }

//   res.status(200).json(sessionData);
// });

// // Check if WhatsApp is connected
// app.get("/check-connection", async (req, res) => {
//   const sessionName = req.query.sessionName || "default-session";

//   if (!sessions[sessionName] || !sessions[sessionName].client) {
//     return res.status(200).json({
//       success: false,
//       isConnected: false,
//       status: "NOT_INITIALIZED",
//       sessionName,
//     });
//   }

//   try {
//     const isConnected = await sessions[sessionName].client.isConnected();
//     sessions[sessionName].status = isConnected ? "CONNECTED" : "DISCONNECTED";

//     res.status(200).json({
//       success: true,
//       isConnected,
//       status: sessions[sessionName].status,
//       sessionName,
//     });
//   } catch (error) {
//     console.error(`Error checking connection for ${sessionName}:`, error);
//     sessions[sessionName].status = "ERROR";

//     res.status(200).json({
//       success: false,
//       isConnected: false,
//       status: "ERROR",
//       error: error.message,
//       sessionName,
//     });
//   }
// });

// // Send a message
// app.post("/send-message", async (req, res) => {
//   try {
//     const { sessionName = "default-session", phone, message } = req.body;

//     if (!phone || !message) {
//       return res.status(400).json({
//         success: false,
//         error: "Missing required fields: phone and message",
//       });
//     }

//     if (!sessions[sessionName] || !sessions[sessionName].client) {
//       return res.status(404).json({
//         success: false,
//         error: "Session not found or not initialized",
//       });
//     }

//     // Check connection status with timeout
//     let isConnected = false;
//     try {
//       const connectionPromise = sessions[sessionName].client.isConnected();
//       const timeoutPromise = new Promise((_, reject) => {
//         setTimeout(() => reject(new Error("Connection check timed out")), 5000);
//       });

//       isConnected = await Promise.race([connectionPromise, timeoutPromise]);
//     } catch (error) {
//       console.error("Error checking connection:", error);
//       return res.status(400).json({
//         success: false,
//         error: "WhatsApp connection check failed: " + error.message,
//       });
//     }

//     if (!isConnected) {
//       return res.status(400).json({
//         success: false,
//         error: "WhatsApp is not connected",
//       });
//     }

//     // Format phone number (remove non-numeric characters)
//     const formattedPhone = phone.replace(/\D/g, "");

//     // Send message with timeout
//     try {
//       const sendPromise = sessions[sessionName].client.sendText(
//         `${formattedPhone}@c.us`,
//         message
//       );

//       const timeoutPromise = new Promise((_, reject) => {
//         setTimeout(() => reject(new Error("Send message timed out")), 15000);
//       });

//       const result = await Promise.race([sendPromise, timeoutPromise]);

//       res.status(200).json({
//         success: true,
//         result,
//         sessionName,
//       });
//     } catch (error) {
//       console.error("Error sending message:", error);
//       res.status(500).json({
//         success: false,
//         error: "Failed to send message: " + error.message,
//       });
//     }
//   } catch (error) {
//     console.error("Error processing send message request:", error);
//     res.status(500).json({
//       success: false,
//       error: error.message,
//     });
//   }
// });

// // Disconnect a session
// app.post("/disconnect", async (req, res) => {
//   try {
//     const sessionName = req.body.sessionName || "default-session";

//     if (!sessions[sessionName] || !sessions[sessionName].client) {
//       return res.status(404).json({
//         success: false,
//         error: "Session not found or not initialized",
//       });
//     }

//     try {
//       const closePromise = sessions[sessionName].client.close();
//       const timeoutPromise = new Promise((_, reject) => {
//         setTimeout(() => reject(new Error("Disconnect timed out")), 5000);
//       });

//       await Promise.race([closePromise, timeoutPromise]);
//     } catch (closeError) {
//       console.error("Error during close:", closeError);
//       // Continue with cleanup even if close fails
//     }

//     delete sessions[sessionName];

//     res.status(200).json({
//       success: true,
//       message: `Session ${sessionName} disconnected`,
//     });
//   } catch (error) {
//     console.error("Error disconnecting:", error);
//     res.status(500).json({
//       success: false,
//       error: error.message,
//     });
//   }
// });

// // Get all active sessions
// app.get("/sessions", (req, res) => {
//   try {
//     const sessionList = Object.keys(sessions).map((name) => ({
//       name,
//       status: sessions[name].status,
//     }));

//     res.status(200).json({
//       success: true,
//       sessions: sessionList,
//     });
//   } catch (error) {
//     res.status(500).json({
//       success: false,
//       error: error.message,
//     });
//   }
// });

// // Health check endpoint
// app.get("/health", (_, res) => {
//   res.status(200).json({ status: "ok" });
// });

// // Start the server
// const PORT = process.env.PORT || 5000;
// app.listen(PORT, () => {
//   console.log(`WhatsApp API Server running on port ${PORT}`);
//   console.log(`Session data will be stored in: ${sessionsDir}`);
// });
// server.js
// const express = require("express");
// const cors = require("cors");
// const { create } = require("venom-bot");

// const app = express();
// app.use(cors());

// let clientInstance = null;

// app.get("/start-session", async (req, res) => {
//   try {
//     // Only create a new session if not already active
//     if (clientInstance) {
//       return res.json({ message: "Already connected or session exists" });
//     }

//     create(
//       "session-name",
//       (base64Qrimg, asciiQR, attempts, urlCode) => {
//         console.log("📲 QR Code generated!");
//         // ✅ Send QR Code back to frontend
//         res.json({ qr: base64Qrimg });
//       },
//       (statusSession, session) => {
//         console.log("Session status:", statusSession);
//       },
//       {
//         headless: true,
//         useChrome: true,
//         logQR: false,
//       }
//     )
//       .then((client) => {
//         clientInstance = client;
//         console.log("✅ WhatsApp client is ready");
//       })
//       .catch((err) => {
//         console.error("❌ Venom init error:", err);
//         if (!res.headersSent) {
//           res.status(500).json({ error: "Failed to create session" });
//         }
//       });
//   } catch (err) {
//     console.error("❌ Error:", err);
//     res.status(500).json({ error: "Internal error" });
//   }
// });

// app.listen(3001, () => {
//   console.log("🚀 Backend running on http://localhost:3001");
// });
const express = require("express");
const cors = require("cors");
const { create } = require("venom-bot");

const app = express();
const PORT = 3001;
app.use(cors());
app.use(express.json());

let clientInstance = null;
let clientStatus = "not_connected";

// Start the session and send the QR code
app.get("/start-session", async (req, res) => {
  try {
    // If the client session is already created, send a response
    if (clientInstance) {
      return res.json({ message: "Session already created" });
    }

    // Create the session
    create(
      "session-name",
      (base64Qrimg) => {
        console.log("📲 QR Code generated");
        res.json({ qr: base64Qrimg }); // Send the QR code to the frontend
      },
      (statusSession) => {
        console.log("Session status:", statusSession);
        clientStatus = statusSession;
      },
      {
        headless: true,
        useChrome: true,
        logQR: false,
      }
    )
      .then((client) => {
        clientInstance = client;
        clientStatus = "connected";
        console.log("✅ Client connected");
      })
      .catch((err) => {
        console.error("❌ Error during Venom session creation:", err);
        if (!res.headersSent) {
          res.status(500).json({ error: "Failed to create session" });
        }
      });
  } catch (err) {
    console.error("❌ Error:", err);
    res.status(500).json({ error: "Internal error" });
  }
});

// Endpoint to check the session status
app.get("/status", (req, res) => {
  res.json({ status: clientStatus });
});

// Endpoint to send a message
app.post("/send-message", async (req, res) => {
  const { number, message } = req.body;
  if (!clientInstance) {
    return res.status(400).json({ error: "Client not initialized" });
  }

  try {
    const fullNumber = number.includes("@c.us") ? number : `${number}@c.us`;
    await clientInstance.sendText(fullNumber, message);
    res.json({ success: true });
  } catch (err) {
    console.error("❌ Send error:", err);
    res.status(500).json({ error: "Failed to send message" });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
