const { build } = require("../package.json")

const appId = "ai.harness.remote.lk"
const productName = "LK Chats"

module.exports = {
  ...build,
  appId,
  productName,
  executableName: productName,
  extraMetadata: {
    name: "lk-chats",
    productName,
    lkDesktopIdentity: { appId, productName }
  },
  win: {
    ...build.win,
    artifactName: "LK-Chats-${version}-win-${arch}-unsigned.${ext}"
  }
}
