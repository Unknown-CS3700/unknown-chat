import express from "express";
import rateLimit from "express-rate-limit";
import signup from "../controllers/SignUpController";
import signin from "../controllers/SigninController";
import { refresh, signout } from "../controllers/RefreshController";
import { getRoomMessages } from "../controllers/MessagesController";
import { createRoom, joinRoom, leaveRoom, listRooms } from "../controllers/RoomsController";
import authMiddleware from "../middleware/authMiddleware";
import { pool } from "../db";

const router = express.Router();

const signinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many attempts. Try again in a few minutes." },
});

const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many signups from this address. Try again later." },
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many refresh attempts. Try again later." },
});

//GET METHODS
router.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "db_down" });
  }
});
router.get("/rooms", authMiddleware, listRooms);
router.get("/rooms/:id/messages", authMiddleware, getRoomMessages);

//POST METHODS
router.post("/signup", signupLimiter, signup);
router.post("/signin", signinLimiter, signin);
router.post("/refresh", refreshLimiter, refresh);
router.post("/signout", signout);
router.post("/rooms", authMiddleware, createRoom);
router.post("/rooms/:id/join", authMiddleware, joinRoom);
router.post("/rooms/:id/leave", authMiddleware, leaveRoom);

export default router;
