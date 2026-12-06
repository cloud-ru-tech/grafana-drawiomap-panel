import React from 'react';
import type { ProblemDetailPart } from '../problems/types';

/** Renders inline backtick spans in plugin-written prose as React `<code>` elements without HTML injection. */
function renderInlineCode(text: string): React.ReactNode {
  if (!text.includes('`')) {
    return text;
  }
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, i) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part
  );
}

/**
 * The details of a problem or of a report entry (the problem list and the Match report). Only plugin prose parses
 * backticks; a `code` part is one `<code>` element; a `literal` part (user or datasource text) stays verbatim.
 */
export function ProblemDetailParts({ parts }: { parts: readonly ProblemDetailPart[] }) {
  return (
    <>
      {parts.map((part, i) => {
        if (part.kind === 'code') {
          return <code key={i}>{part.text}</code>;
        }
        if (part.kind === 'prose') {
          return <React.Fragment key={i}>{renderInlineCode(part.text)}</React.Fragment>;
        }
        return <React.Fragment key={i}>{part.text}</React.Fragment>;
      })}
    </>
  );
}
