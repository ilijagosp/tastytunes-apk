import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = join(projectRoot, "android/app/build/outputs/apk/debug");
const metadata = JSON.parse(readFileSync(join(outputDir, "output-metadata.json"), "utf8"));
const apkName = metadata.elements?.[0]?.outputFile;
if (!apkName) throw new Error("Gradle did not report a debug APK filename.");

const apkPath = join(outputDir, apkName);
if (!existsSync(apkPath)) throw new Error(`Gradle APK not found: ${apkPath}`);

const archiveDir = join(projectRoot, "android/apk-archive");
const archivedPath = join(archiveDir, basename(apkName));
mkdirSync(archiveDir, { recursive: true });

if (existsSync(archivedPath)) {
  const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  if (digest(apkPath) !== digest(archivedPath)) {
    throw new Error(
      `${basename(apkName)} already exists with different contents. Increase Android versionName and versionCode before making another APK.`,
    );
  }
  console.log(`APK already archived: ${archivedPath}`);
} else {
  copyFileSync(apkPath, archivedPath);
  console.log(`Archived APK: ${archivedPath}`);
}
