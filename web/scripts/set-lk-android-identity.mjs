import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const android = resolve(import.meta.dirname, "../android/app")
const { LK_APP_ID: appId, LK_APP_NAME: appName } = process.env
if (!appId || !appName) throw new Error("Set LK_APP_ID and LK_APP_NAME before stamping Android identity")

const gradlePath = resolve(android, "build.gradle")
const gradle = readFileSync(gradlePath, "utf8")
const applicationId = /^(\s*applicationId\s*=?\s*)["'][^"']+["']/m
if (!/^\s*namespace\s*=?\s*["']ai\.harness\.remote["']/m.test(gradle) || !applicationId.test(gradle)) {
  throw new Error("Regenerate web/android with Capacitor's upstream identity before building LK Chats")
}

const label = appName.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
const stringsPath = resolve(android, "src/main/res/values/strings.xml")
const strings = readFileSync(stringsPath, "utf8")
const labels = /(<string name="(?:app_name|title_activity_main)">)[^<]*(<\/string>)/g
if ([...strings.matchAll(labels)].length !== 2) throw new Error(`Could not locate Android labels in ${stringsPath}`)

writeFileSync(gradlePath, gradle.replace(applicationId, (_, declaration) => `${declaration}"${appId}"`))
writeFileSync(stringsPath, strings.replace(labels, (_, open, close) => `${open}${label}${close}`))
