import { app } from "electron";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

// Read only TRACEON's configuration before any project processes start.
const configRoot = app.isPackaged ? app.getPath("userData") : resolve(app.getAppPath(), "../..");
const configFile = join(configRoot, ".env");
if (existsSync(configFile)) process.loadEnvFile(configFile);
export const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
delete process.env.GEMINI_API_KEY;
