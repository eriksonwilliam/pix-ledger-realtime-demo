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

test("ledger registra a amostra fictícia e exibe saldo derivado", () => {
  const output = runCli(["--ledger"]);
  assert.match(output, /Ledger fictício/);
  assert.match(output, /lanc_fict_0001/);
  assert.match(output, /lanc_fict_0005/);
  assert.match(output, /Lançamentos \(ordem de postagem\): 5/);
  assert.match(output, /Saldo derivado: R\$ 3\.542,95/);
});

test("extrato exibe lançamentos em ordem cronológica determinística", () => {
  const output = runCli(["--extrato"]);
  assert.match(output, /Extrato fictício/);
  assert.match(output, /Lançamentos no extrato: 5/);
  assert.match(output, /Saldo derivado: R\$ 3\.542,95/);
  assert.ok(
    output.indexOf("lanc_fict_0001") < output.indexOf("lanc_fict_0005"),
  );
});

test("correção de exemplo cria compensatório sem alterar o saldo original", () => {
  const output = runCli(["--correcao"]);
  assert.match(output, /lançamento compensatório/i);
  assert.match(output, /lanc_fict_0006 compensa lanc_fict_0005/);
  assert.match(output, /Correção fictícia de exemplo/);
  assert.match(output, /Lançamentos no extrato: 6/);
  assert.match(output, /Saldo derivado: R\$ 3\.666,40/);
});

test("mais de um modo na mesma execução retorna código de erro", () => {
  assert.throws(
    () => runCli(["--ledger", "--extrato"]),
    (error: unknown) => {
      if (!(error instanceof Error) || !("status" in error)) return false;
      return error.status === 1;
    },
  );
});
