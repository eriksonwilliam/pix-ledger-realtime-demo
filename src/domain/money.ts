export function assertIntegerCents(value: number, label = "centavos"): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} deve ser um inteiro seguro em centavos`);
  }
  return value;
}

export function assertPositiveCents(value: number, label = "centavos"): number {
  assertIntegerCents(value, label);
  if (value <= 0) {
    throw new RangeError(`${label} deve ser maior que zero`);
  }
  return value;
}

export function formatBRL(cents: number): string {
  assertIntegerCents(cents, "valor em centavos");
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  const reais = Math.trunc(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const centavos = String(absolute % 100).padStart(2, "0");
  return `${sign}R$ ${reais},${centavos}`;
}
