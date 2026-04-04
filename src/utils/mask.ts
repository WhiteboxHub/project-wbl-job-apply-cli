const SECRET_PATTERNS = [
  /\b(sk-ant-[a-zA-Z0-9-_]+)\b/g,
  /\b(sk-[a-zA-Z0-9-_]+)\b/g,
  /\b(gsk_[a-zA-Z0-9-_]+)\b/g,
  /\b(xai-[a-zA-Z0-9-_]+)\b/g,
  /\b(AIza[0-9A-Za-z\-_]+)\b/g,
  /\b([A-Za-z0-9_\-]{20,})\b/g
];

export function maskSensitiveString(value: string): string {
  return SECRET_PATTERNS.reduce((masked, pattern) => {
    return masked.replace(pattern, (match) => maskToken(match));
  }, value);
}

export function maskToken(value: string): string {
  if (value.length <= 8) {
    return "*".repeat(value.length);
  }

  return `${value.slice(0, 5)}...${"*".repeat(4)}`;
}
