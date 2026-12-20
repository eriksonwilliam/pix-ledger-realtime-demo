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

test("conciliação em tempo real lista classificações, divergências e resolução auditável", () => {
  const output = runCli(["--conciliacao"]);
  assert.match(output, /Conciliação em tempo real/);
  assert.match(output, /Classificações dos eventos esperados/);
  assert.match(output, /\[conciliado\] evt_fict_0001 -> lanc_fict_0001/);
  assert.match(output, /\[divergente por valor\] evt_fict_conc_valor/);
  assert.match(output, /\[divergente por conta\] evt_fict_conc_conta/);
  assert.match(output, /\[duplicado\] evt_fict_0004/);
  assert.match(output, /\[pendente\] evt_fict_conc_pendente/);
  assert.match(output, /Fila de divergências/);
  assert.match(output, /\[div_fict_0001\] divergente por valor — resolvida/);
  assert.match(output, /\[div_fict_0002\] divergente por conta — aberta/);
  assert.match(output, /\[div_fict_0003\] duplicado — aberta/);
  assert.match(output, /\[div_fict_0004\] ausente — aberta/);
  assert.match(output, /Próximo passo manual:/);
  assert.match(output, /Resolução manual registrada/);
  assert.match(output, /divergência resolvida div_fict_0001/);
  assert.match(output, /- conciliado: 1/);
  assert.match(output, /- pendente: 1/);
  assert.match(output, /- divergente por valor: 1/);
  assert.match(output, /- divergente por conta: 1/);
  assert.match(output, /- duplicado: 1/);
  assert.match(output, /- ausente: 1/);
  assert.match(output, /Lançamentos no ledger: 6/);
  assert.match(output, /Saldo derivado: R\$ 6\.042,95/);
  assert.match(
    output,
    /Nenhum lançamento foi criado, editado, removido ou compensado pela conciliação/,
  );
  assert.match(output, /Ledger e saldo idênticos antes e depois da resolução: sim/);
});

test("observabilidade exibe métricas, logs JSONL seguros, correlação e alertas simulados", () => {
  const output = runCli(["--observabilidade"]);
  assert.match(output, /Observabilidade da demo/);
  assert.match(output, /- Eventos recebidos: 17/);
  assert.match(output, /- Duplicados: 2/);
  assert.match(output, /- Conflitos: 2/);
  assert.match(output, /- Lançamentos: 6/);
  assert.match(output, /- Divergências detectadas: 2/);
  assert.match(output, /- Divergências resolvidas: 1/);
  assert.match(output, /- Divergências abertas: 1/);
  assert.match(output, /corr_fict_[0-9a-f]{12}/);
  assert.match(output, /OBS_DIVERGENCE_OPEN/);
  assert.match(output, /OBS_PENDING_DELAYED/);
  assert.match(output, /evt_fict_obs_div -> corr_fict_[0-9a-f]{12}/);
  assert.match(output, /lançamento=lanc_fict_0006/);
  assert.match(output, /dados 100% fictícios/);

  const allowed = new Set([
    "sequence",
    "timestamp",
    "level",
    "component",
    "event",
    "correlationId",
    "eventId",
    "entryId",
    "divergenceId",
    "reversesEntryId",
    "classification",
    "status",
    "kind",
    "ageMs",
    "thresholdMs",
  ]);
  const logLines = output.split(/\r?\n/).filter((line) => line.startsWith("{"));
  assert.ok(logLines.length >= 30);
  for (const line of logLines) {
    const record = JSON.parse(line) as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      assert.ok(allowed.has(key), `campo não permitido no log: ${key}`);
    }
    assert.match(String(record.correlationId), /^corr_fict_[0-9a-f]{12}$/);
  }

  for (const sensitive of [
    "exemplo.invalid",
    "Transportadora Fictícia Ltda",
    "Ana Cliente Fictícia",
    "Recebimento fictício de frete",
    "Repasse fictício semanal",
    "R$",
  ]) {
    assert.ok(!output.includes(sensitive), `dado sensível exibido: ${sensitive}`);
  }
});

test("saude verifica a demo localmente sem servidor e retorna status ok", () => {
  const output = runCli(["--saude"]);
  assert.match(output, /Saúde da demo/);
  assert.match(output, /sem servidor e sem integração externa/);
  assert.match(output, /\[OK\] amostra_ficticia/);
  assert.match(output, /\[OK\] ledger_derivado/);
  assert.match(output, /\[OK\] conciliacao_sem_pendencias/);
  assert.match(output, /\[OK\] metricas_e_logs/);
  assert.match(output, /\[OK\] sem_alertas_simulados/);
  assert.match(output, /- Eventos recebidos: 10/);
  assert.match(output, /- Duplicados: 0/);
  assert.match(output, /- Conflitos: 0/);
  assert.match(output, /- Lançamentos: 5/);
  assert.match(output, /Status: ok/);
  assert.ok(!output.includes("exemplo.invalid"));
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
