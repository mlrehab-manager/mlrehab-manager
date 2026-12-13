// Bounded, linear scan. A repeated-group regular expression over multi-MiB
// ciphertext can overflow the regexp stack even for a valid backup.
export function validBase64(value, maxBytes) {
  if (
    typeof value !== "string" ||
    value.length > 4 * Math.ceil(maxBytes / 3) ||
    value.length % 4 !== 0
  )
    return false;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (
    value.indexOf("=") === (padding ? value.length - padding : -1) &&
    !/[^A-Za-z0-9+/=]/.test(value)
  );
}
