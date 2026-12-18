const placeholder = /\{\w+\}/g;

export function variables(value) {
  return value.match(placeholder)?.sort() ?? [];
}

export function blankKeys(values) {
  return Object.keys(values).filter(key => !values[key].trim());
}

export function problem(value, original) {
  if (typeof value !== 'string' || !value.trim()) return '문구를 입력하세요.';
  if (/[{}]/.test(value.replace(placeholder, '')) ||
      variables(value).join() !== variables(original).join()) {
    return '변수와 중괄호를 확인하세요. ' + variables(original).join(' ');
  }
  return '';
}

export function missingGlyphs(value, fonts) {
  if (!fonts) return '';
  return [...new Set(value.replace(placeholder, ''))].filter(c => !/\s/.test(c) &&
    !fonts.primary.includes(c) && (/[가-힣]/.test(c) || !fonts.fallback.includes(c))).join('');
}
