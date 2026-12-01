import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { db, refreshTokens } from "./db";

const ACCESS_TTL = "15m";
const REFRESH_DAYS = 7;

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export async function issueTokens(user: { id: string; displayName: string }) {
  const token = jwt.sign({ name: user.displayName }, process.env.JWT_SECRET!, {
    subject: user.id,
    expiresIn: ACCESS_TTL,
  });

  const refreshToken = crypto.randomBytes(32).toString("hex");
  await db.insert(refreshTokens).values({
    userId: user.id,
    tokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + REFRESH_DAYS * 24 * 60 * 60 * 1000),
  });

  return { token, refreshToken };
}
