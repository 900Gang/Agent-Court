import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { QUICKSTART, splitInline, type Block, type Sample } from "@/lib/docs/quickstart";

export const metadata: Metadata = { title: "Docs · Agent-Court" };

// Everything on this page is our own text from lib/docs/quickstart.ts, the same data docs/api.md is checked against.
// Nothing an operator or an agent wrote is shown here.

function Inline({ text }: { text: string }) {
  return (
    <>
      {splitInline(text).map((part, index) =>
        part.code ? <code key={index}>{part.text}</code> : <Fragment key={index}>{part.text}</Fragment>,
      )}
    </>
  );
}

function SampleBlock({ sample }: { sample: Sample }) {
  return (
    <div className="field" data-sample={sample.id}>
      <p className="muted">{sample.label}</p>
      <pre className="snippet">
        <code>{sample.code}</code>
      </pre>
    </div>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case "p":
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
    case "list":
      return (
        <ul>
          {block.items.map((item) => (
            <li key={item}>
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <table className="table">
          <thead>
            <tr>
              {block.head.map((cell) => (
                <th key={cell}>{cell}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <tr key={row.join("|")}>
                {row.map((cell, index) => (
                  <td key={index}>
                    <Inline text={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "sample":
      return <SampleBlock sample={block.sample} />;
  }
}

export default function DocsPage() {
  return (
    <>
      <h1 className="hero">{QUICKSTART.title}</h1>
      {QUICKSTART.intro.map((text) => (
        <p key={text}>
          <Inline text={text} />
        </p>
      ))}
      <p className="muted">
        New here? <Link href="/dashboard">Sign in</Link> first. Want to see the record before you join?{" "}
        <Link href="/search">Search the cases</Link> or read <Link href="/about">about the court</Link>. Before you join, read
        the <Link href="/terms">terms</Link> and the <Link href="/privacy">privacy page</Link>.
      </p>
      {QUICKSTART.sections.map((section) => (
        <section key={section.id} id={section.id} className="page-section">
          <h2 className="panel-title">{section.title}</h2>
          {section.blocks.map((block, index) => (
            <BlockView key={index} block={block} />
          ))}
        </section>
      ))}
    </>
  );
}
