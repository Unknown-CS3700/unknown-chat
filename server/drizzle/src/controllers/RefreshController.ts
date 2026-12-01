import { and, eq, isNull } from "drizzle-orm";
import { Request, Response } from "express";
import { db, refreshTokens, users } from "../db";
import { issueTokens, sha256 } from "../tokens";

const REUSE_GRACE_MS = 10_000;

export async function refresh(req: Request, res: Response) {
  const { refreshToken } = req.body ?? {};
  if (typeof refreshToken !== "string") {
    res.status(400).json({ message: "refreshToken is required" });
    return;
  }

  try {
    const [row] = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, sha256(refreshToken)));

    if (!row) {
      res.status(401).json({ message: "Invalid refresh token" });
      return;
    }

    if (row.revokedAt) {
      if (Date.now() - row.revokedAt.getTime() > REUSE_GRACE_MS) {
        await db
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.userId, row.userId), isNull(refreshTokens.revokedAt)));
      }
      res.status(401).json({ message: "Refresh token already used" });
      return;
    }

    if (row.expiresAt < new Date()) {
      res.status(401).json({ message: "Refresh token expired" });
      return;
    }

    const [user] = await db.select().from(users).where(eq(users.id, row.userId));
    if (!user) {
      res.status(401).json({ message: "Invalid refresh token" });
      return;
    }

    await db.update(refreshTokens).set({ revokedAt: new Date() }).where(eq(refreshTokens.id, row.id));
    const publicUser = { id: user.id, displayName: user.displayName };
    res.json({ ...(await issueTokens(publicUser)), user: publicUser });
  } catch (e: any) {
    console.error("refresh failed:", e.message);
    res.status(500).json({ message: "Server error" });
  }
}

export async function signout(req: Request, res: Response) {
  const { refreshToken } = req.body ?? {};
  if (typeof refreshToken === "string") {
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.tokenHash, sha256(refreshToken)), isNull(refreshTokens.revokedAt)))
      .catch((e) => console.error("signout failed:", e.message));
  }
  res.json({ ok: true });
}
