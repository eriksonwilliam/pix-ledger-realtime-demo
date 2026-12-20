import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const readProjectFile = (relativePath: string): string =>
  readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");

const posts = [
  {
    file: "docs/posts/idempotencia-de-eventos-pix.md",
    issue: "issues/2",
    doc: "docs/idempotencia.md",
  },
  {
    file: "docs/posts/ledger-imutavel-saldo-derivado.md",
    issue: "issues/3",
    doc: "docs/ledger.md",
  },
  {
    file: "docs/posts/conciliacao-tempo-real-divergencias.md",
    issue: "issues/4",
    doc: "docs/conciliacao.md",
  },
];

test("release v1.0.0 declara versão, licença MIT e scripts essenciais", () => {
  const pkg = JSON.parse(readProjectFile("package.json")) as {
    version: string;
    license?: string;
    scripts: Record<string, string>;
  };

  assert.equal(pkg.version, "1.0.0");
  assert.equal(pkg.license, "MIT");

  for (const script of [
    "demo",
    "validar",
    "ledger",
    "extrato",
    "correcao",
    "conciliacao",
    "observabilidade",
    "saude",
    "test",
    "typecheck",
  ]) {
    assert.ok(pkg.scripts[script], `script ausente: ${script}`);
  }

  const license = readProjectFile("LICENSE");
  assert.match(license, /^MIT License/);
  assert.match(license, /Permission is hereby granted/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
});

test(".gitignore cobre dependências, cobertura e artefatos gerados", () => {
  const lines = readProjectFile(".gitignore")
    .split(/\r?\n/)
    .map((line) => line.trim());

  for (const entry of [
    "node_modules/",
    "coverage/",
    "dist/",
    "out/",
    ".nyc_output/",
    "*.tsbuildinfo",
  ]) {
    assert.ok(lines.includes(entry), `entrada ausente no .gitignore: ${entry}`);
  }
});

test("notas técnicas existem, são fictícias e referenciam issue e documentação", () => {
  for (const post of posts) {
    assert.ok(existsSync(new URL(`../${post.file}`, import.meta.url)), `${post.file} ausente`);

    const content = readProjectFile(post.file);
    assert.match(content, /fict[íi]ci/i);
    assert.match(content, /\.invalid/);
    assert.ok(content.includes(post.issue), `${post.file} sem referência a ${post.issue}`);
    assert.ok(content.includes(post.doc), `${post.file} sem referência a ${post.doc}`);
  }
});

test("README final linka as notas, comandos, limites e licença", () => {
  const readme = readProjectFile("README.md");

  for (const post of posts) {
    assert.ok(readme.includes(`(${post.file})`), `README sem link para ${post.file}`);
  }

  assert.match(readme, /## Como executar/);
  assert.match(readme, /## Limites da demo/);
  assert.match(readme, /## Notas técnicas/);
  assert.match(readme, /## Licença/);
  assert.ok(readme.includes("1.0.0"));
  assert.ok(readme.includes("npm run conciliacao"));
  assert.ok(readme.includes("npm run saude"));
});
