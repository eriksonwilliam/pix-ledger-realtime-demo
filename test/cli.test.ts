import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function runCli(args: readonly string[]): string {
  return execFileSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
}

test("npm run validar valida a amostra e encerra com sucesso", () => {
  const output = runCli(["--validar"]);
  assert.match(output, /OK: \d+ eventos fictícios validados/);
});

test("demo exibe a linha do tempo e o resumo da amostra fictícia", () => {
  const output = runCli([]);
  assert.match(output, /dados fictícios/i);
  assert.match(output, /pix\.received/);
  assert.match(output, /pix\.sent/);
  assert.match(output, /Resumo da amostra/);
  assert.match(output, /R\$ 4\.089,90/);
  assert.match(output, /R\$ 546,95/);
});

test("argumento desconhecido retorna código de erro", () => {
  assert.throws(
    () => runCli(["--inexistente"]),
    (error: unknown) => {
      if (!(error instanceof Error) || !("status" in error)) return false;
      return error.status === 1;
    },
  );
});
