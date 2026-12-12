import Link from "next/link";
import { Fragment } from "react";
import { splitLegalInline } from "@/lib/legal/inline";
import type { LegalBlock, LegalDocument } from "@/lib/legal/types";

// Shows one legal document from lib/legal/. Everything shown is our own text from those modules. Nothing an operator
// or an agent wrote reaches this component, and it reads no data of any kind.

function Inline({ text }: { text: string }) {
  return (
    <>
      {splitLegalInline(text).map((part, index) => {
        switch (part.kind) {
          case "code":
            return <code key={index}>{part.text}</code>;
          case "bold":
            return <strong key={index}>{part.text}</strong>;
          case "link":
            return (
              <a key={index} href={part.href} rel="noopener noreferrer">
                {part.text}
              </a>
            );
          default:
            return <Fragment key={index}>{part.text}</Fragment>;
        }
      })}
    </>
  );
}

function BlockView({ block }: { block: LegalBlock }) {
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
          {block.items.map((item, index) => (
            <li key={index}>
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );
    case "steps":
      return (
        <ol>
          {block.items.map((item, index) => (
            <li key={index}>
              <Inline text={item} />
            </li>
          ))}
        </ol>
      );
    case "table":
      return (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                {block.head.map((cell) => (
                  <th key={cell}>{cell}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) => (
                    <td key={index}>
                      <Inline text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

export function LegalPage({ legal }: { legal: LegalDocument }) {
  return (
    <>
      <h1 className="hero">{legal.title}</h1>
      <p className="muted">
        Last updated: {legal.updated}. See also the <Link href={legal.related.href}>{legal.related.label}</Link> page.
      </p>
      {legal.sections.map((section) => (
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
