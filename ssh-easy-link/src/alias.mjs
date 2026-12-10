// Alias rule (behavior.md「配置与打包差异」): Unicode letters/digits (Chinese included) plus _ - . ,
// 1–63 characters, not starting with '-'. Whitespace, # * ? ! " ' and commas are rejected because ssh_config
// treats them as pattern syntax or separators. Every alias valid under the C# rule stays valid.
const ALIAS = /^(?!-)[\p{L}\p{N}_.-]+$/u;

export function aliasProblem(alias) {
  if (typeof alias !== 'string' || alias.length === 0) return '连接名不能为空。';
  const length = [...alias].length;
  if (length > 63) return '连接名最多 63 个字。';
  if (alias.startsWith('-')) return '连接名不能以短横线开头。';
  if (!ALIAS.test(alias)) return '连接名只能用文字、数字、下划线、短横线和点，不能有空格或 # * ? ! " \' , 这些符号。';
  return null;
}
export const isValidAlias = alias => aliasProblem(alias) === null;
export const sameAlias = (a, b) => a.toLowerCase() === b.toLowerCase();
