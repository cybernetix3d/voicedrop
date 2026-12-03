const fs = require('fs');
const path = require('path');

// Stamps assets/icon.ico and Windows metadata directly onto VoiceDrop.exe
// without needing winCodeSign (which fails on Windows without symlink privileges).
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const exePath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.exe`
  );
  const iconPath = path.join(context.packager.projectDir, 'assets', 'icon.ico');

  if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) {
    return;
  }

  const rceditMod = require('rcedit');
  const rcedit = typeof rceditMod === 'function' ? rceditMod : (rceditMod.rcedit || rceditMod.default);
  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      ProductName: 'VoiceDrop',
      FileDescription: 'VoiceDrop — WhatsApp Voice Note Transcriber',
      CompanyName: 'VoiceDrop',
      OriginalFilename: 'VoiceDrop.exe',
    },
    'file-version': context.packager.appInfo.version,
    'product-version': context.packager.appInfo.version,
  });

  console.log(`  • stamped custom icon onto ${path.basename(exePath)}`);
};
