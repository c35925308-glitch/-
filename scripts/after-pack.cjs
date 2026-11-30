// electron-builder afterPack: ASTRA_JARVIS.exe에 자비스 아이콘과 버전 정보를 넣는다.
// 순수 JavaScript(resedit)로 처리하므로 Windows/Linux 어디서 빌드해도 동일하게 동작한다 (wine 불필요).
const ResEdit = require('resedit');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const exePath = join(ctx.appOutDir, 'ASTRA_JARVIS.exe');
  const icoPath = join(ctx.packager.projectDir, 'assets', 'JARVIS_ICON.ico');
  const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconFile = ResEdit.Data.IconFile.from(readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups[0] ?? { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, target.id, target.lang, iconFile.icons.map((i) => i.data));

  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  const langs = vi.getAllLanguagesForStringValues();
  const lang = langs[0] ?? { lang: 1033, codepage: 1200 };
  vi.setStringValues(lang, {
    FileDescription: 'ASTRA JARVIS AI',
    ProductName: 'ASTRA JARVIS AI',
    CompanyName: 'ASTRA JARVIS',
    InternalName: 'ASTRA_JARVIS',
    OriginalFilename: 'ASTRA_JARVIS.exe',
    LegalCopyright: 'ASTRA JARVIS AI',
    FileVersion: '15.0.0.0',
    ProductVersion: '15.0.0.0',
  });
  vi.setFileVersion(15, 0, 0, 0, lang.lang);
  vi.setProductVersion(15, 0, 0, 0, lang.lang);
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • 아이콘/버전 정보 적용 완료:', exePath);
};
