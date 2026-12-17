import { app } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const appData = app.getPath("appData");
const defaultProfile = app.isPackaged ? join(appData, "TRACEON") : join(appData, "@traceon", "desktop");
const legacyProfile = app.isPackaged ? join(appData, "Shrike") : join(appData, "@shrike", "desktop");
const currentProfile = app.getPath("userData");
const profile = currentProfile === defaultProfile && !existsSync(defaultProfile) && existsSync(legacyProfile) ? legacyProfile : currentProfile;
mkdirSync(profile, { recursive: true });
app.setName("TRACEON");
app.setPath("userData", profile);

// Read only TRACEON's configuration before any project processes start.
const configRoot = app.isPackaged ? app.getPath("userData") : resolve(app.getAppPath(), "../..");
const configFile = join(configRoot, ".env");
if (existsSync(configFile)) process.loadEnvFile(configFile);
export const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
delete process.env.GEMINI_API_KEY;
