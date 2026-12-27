// 发布前检查安装包里有没有授权公钥：node scripts/check-license-key.mjs [mod.rs 的路径]
// 公钥为空时软件不启用授权，自动录制不限数量；格式不对的公钥会被忽略，结果一样。
import { readFileSync } from "node:fs";

const path = process.argv[2] ?? "src-tauri/src/licensing/mod.rs";
const list = readFileSync(path, "utf8").match(/^const PUBLIC_KEYS: &\[&str\] = &\[([^\]]*)\];/m);
if (!list) {
  console.error(`${path} 中没有找到 PUBLIC_KEYS`);
  process.exit(1);
}
const keys = [...list[1].replace(/\/\/.*$/gm, "").matchAll(/"([^"]*)"/g)].map((match) => match[1]);
const bad = keys.filter((key) => !/^[A-Za-z0-9+/]{43}=$/.test(key));
if (keys.length === 0 || bad.length > 0) {
  console.error(
    keys.length === 0
      ? `${path} 的 PUBLIC_KEYS 是空的：填上 xiaofany.com 后台「激活码」页显示的公钥再发版`
      : `${path} 的 PUBLIC_KEYS 里有格式不对的公钥（应为 32 字节的 base64）：${bad.join("、")}`,
  );
  process.exit(1);
}
console.log(`授权公钥 ${keys.length} 把，格式正确`);
