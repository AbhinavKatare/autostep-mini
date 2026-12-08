import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    keyCounter += 1;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={`code_${keyCounter}`}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`bold_${keyCounter}`} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={`em_${keyCounter}`} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

type Block =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "code"; readonly lines: string[] }
  | { readonly kind: "ul"; readonly items: string[] }
  | { readonly kind: "ol"; readonly items: string[] }
  | { readonly kind: "paragraph"; readonly lines: string[] };

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        if (nextLine.trim().startsWith("```")) {
          i += 1;
          break;
        }
        codeLines.push(nextLine);
        i += 1;
      }
      blocks.push({ kind: "code", lines: codeLines });
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch !== null && headingMatch[1] !== undefined && headingMatch[2] !== undefined) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: headingMatch[2] });
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? "").trim();
        const itemMatch = /^[-*]\s+(.+)$/.exec(current);
        if (itemMatch === null || itemMatch[1] === undefined) break;
        items.push(itemMatch[1]);
        i += 1;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const current = (lines[i] ?? "").trim();
        const itemMatch = /^\d+\.\s+(.+)$/.exec(current);
        if (itemMatch === null || itemMatch[1] === undefined) break;
        items.push(itemMatch[1]);
        i += 1;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      const currentTrimmed = current.trim();
      if (
        currentTrimmed.length === 0 ||
        currentTrimmed.startsWith("```") ||
        /^(#{1,3})\s+/.test(currentTrimmed) ||
        /^[-*]\s+/.test(currentTrimmed) ||
        /^\d+\.\s+/.test(currentTrimmed)
      ) {
        break;
      }
      paragraphLines.push(current);
      i += 1;
    }
    if (paragraphLines.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraphLines });
    }
  }

  return blocks;
}

export interface MarkdownContentProps {
  readonly content: string;
  readonly className?: string;
}

export function MarkdownContent({ content, className }: MarkdownContentProps): JSX.Element {
  const blocks = parseBlocks(content);

  return (
    <div className={cn("space-y-2.5 text-sm leading-relaxed text-foreground", className)}>
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case "heading": {
            const headingClasses =
              block.level === 1
                ? "text-base font-bold tracking-tight"
                : block.level === 2
                  ? "text-sm font-semibold tracking-tight"
                  : "text-xs font-semibold uppercase tracking-wide text-muted-foreground";
            return (
              <p key={idx} className={headingClasses}>
                {renderInlineMarkdown(block.text)}
              </p>
            );
          }
          case "code":
            return (
              <pre
                key={idx}
                className="overflow-x-auto rounded-lg border bg-muted/60 p-3 font-mono text-xs leading-relaxed text-foreground"
              >
                <code>{block.lines.join("\n")}</code>
              </pre>
            );
          case "ul":
            return (
              <ul key={idx} className="list-disc space-y-1 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={idx} className="list-decimal space-y-1 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
                ))}
              </ol>
            );
          case "paragraph":
            return (
              <p key={idx} className="whitespace-pre-wrap">
                {renderInlineMarkdown(block.lines.join("\n"))}
              </p>
            );
        }
      })}
    </div>
  );
}
