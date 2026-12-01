import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { Request, Response } from "express";
import { db, users } from "../db";
import { issueTokens } from "../tokens";

export default async function signin(req: Request, res: Response) {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    res.status(400).json({ message: "email and password are required" });
    return;
  }

  try {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, String(email).trim().toLowerCase()));

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      res.status(401).json({ message: "Invalid email or password" });
      return;
    }

    const publicUser = { id: user.id, displayName: user.displayName };
    const tokens = await issueTokens(publicUser);
    res.json({ ...tokens, user: publicUser });
  } catch (e: any) {
    console.error("signin failed:", e.message);
    res.status(500).json({ message: "Server error" });
  }
}
