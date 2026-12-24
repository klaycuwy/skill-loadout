// ---------------------------------------------------------------------------
// SKILL.md YAML frontmatter parser (tolerant, zero dependencies)
// ---------------------------------------------------------------------------

const DOUBLE_QUOTE_ESCAPES = { n: '\n', r: '\r', t: '\t', 0: '\0' };

/** A plain (unquoted) scalar: drop an inline comment, which needs whitespace before the `#`. */
function plainYamlScalar(raw) {
  const s = raw.trim();
  const commentIdx = s.search(/\s+#/);
  return (commentIdx >= 0 ? s.slice(0, commentIdx) : s).trim();
}

/**
 * Read a quoted scalar that starts in `first` and may go on in the indented lines from `next`.
 * Returns { value, next } (the line after the closing quote), or null when it is not a well-formed
 * quoted value; the caller then shows the text as it is rather than hiding it.
 *
 * Line breaks fold as in YAML: one becomes a space, each further blank line a newline, and in double
 * quotes a backslash at the end of a line joins without a space.
 */
function readQuotedScalar(first, lines, next) {
  const quote = first[0];
  let text = first.slice(1);
  let out = '';
  for (;;) {
    let joined = false;
    let pendingSpace = ''; // whitespace before a line break is not part of the value
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          out += pendingSpace + "'";
          pendingSpace = '';
          i++;
          continue;
        }
        // Only a comment may follow the closing quote.
        if (!/^(\s+#.*|\s*)$/.test(text.slice(i + 1))) return null;
        return { value: out + pendingSpace, next };
      }
      if (ch === ' ' || ch === '\t') {
        pendingSpace += ch;
        continue;
      }
      out += pendingSpace;
      pendingSpace = '';
      if (quote === '"' && ch === '\\') {
        const esc = text[i + 1];
        if (esc === undefined) {
          joined = true;
          break;
        }
        const code = /^(?:x([0-9a-f]{2})|u([0-9a-f]{4}))/i.exec(text.slice(i + 1));
        if (code) {
          out += String.fromCharCode(Number.parseInt(code[1] || code[2], 16));
          i += code[0].length;
        } else {
          out += DOUBLE_QUOTE_ESCAPES[esc] ?? esc;
          i++;
        }
        continue;
      }
      out += ch;
    }

    let blanks = 0;
    while (next < lines.length && lines[next].trim() === '') {
      blanks++;
      next++;
    }
    // A line without indentation is the next key: the quote was never closed.
    if (next >= lines.length || !/^\s/.test(lines[next])) return null;
    if (blanks > 0) out += '\n'.repeat(blanks);
    else if (!joined) out += ' ';
    text = lines[next].trimStart();
    next++;
  }
}

export function parseSkillFrontmatter(content) {
  const result = { name: null, description: '' };
  if (typeof content !== 'string' || content.length === 0) {
    return result;
  }
  // Strip UTF-8 BOM if present
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = text.split(/\r?\n/);
  if (lines.length < 2 || lines[0].trim() !== '---') {
    return result;
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return result;
  }

  const fmLines = lines.slice(1, endIdx);
  let i = 0;
  while (i < fmLines.length) {
    const line = fmLines[i];
    // Skip blank lines and comments
    if (/^\s*(#.*)?$/.test(line)) {
      i++;
      continue;
    }
    // Only consider top-level key: value lines (no leading indentation)
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1];
    const rest = m[2].trim();
    i++;

    if (key !== 'name' && key !== 'description') {
      continue;
    }

    // Block scalar: |, >, |-, >-, |+, >+
    if (/^[|>][+-]?\d*(\s+#.*)?$/.test(rest)) {
      const style = rest[0]; // '|' literal, '>' folded
      const chomp = rest[1] === '-' ? 'strip' : rest[1] === '+' ? 'keep' : 'clip';
      const blockLines = [];
      let baseIndent = null;

      while (i < fmLines.length) {
        const bl = fmLines[i];
        if (bl.trim() === '') {
          blockLines.push('');
          i++;
          continue;
        }
        const indentMatch = bl.match(/^(\s+)/);
        if (!indentMatch) {
          break;
        }
        const indentLen = indentMatch[1].length;
        if (baseIndent === null) {
          baseIndent = indentLen;
        }
        if (indentLen < baseIndent) {
          break;
        }
        blockLines.push(bl.slice(baseIndent));
        i++;
      }

      // Trim trailing blank lines unless keep
      if (chomp !== 'keep') {
        while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '') {
          blockLines.pop();
        }
      }

      let value;
      if (style === '>') {
        // Fold single newlines into spaces, keep blank lines as paragraph breaks
        const parts = [];
        let para = [];
        for (const bl of blockLines) {
          if (bl === '') {
            if (para.length > 0) {
              parts.push(para.join(' '));
              para = [];
            }
            parts.push('');
          } else {
            para.push(bl);
          }
        }
        if (para.length > 0) {
          parts.push(para.join(' '));
        }
        value = parts.join('\n').trim();
      } else {
        value = blockLines.join('\n').trim();
      }

      if (key === 'name' && value) result.name = value;
      if (key === 'description') result.description = value;
      continue;
    }

    // Quoted value, on the key's own line or starting on the next one
    let quotedStart = rest;
    let quotedNext = i;
    if (rest === '' && i < fmLines.length && /^\s+['"]/.test(fmLines[i])) {
      quotedStart = fmLines[i].trimStart();
      quotedNext = i + 1;
    }
    if (quotedStart.startsWith('"') || quotedStart.startsWith("'")) {
      const quoted = readQuotedScalar(quotedStart, fmLines, quotedNext);
      if (quoted) {
        i = quoted.next;
        const value = quoted.value.trim();
        if (key === 'name' && value) result.name = value;
        if (key === 'description') result.description = value;
        continue;
      }
    }

    // Plain value, possibly with indented continuation lines
    if (rest.length > 0) {
      const cont = [plainYamlScalar(rest)];
      while (i < fmLines.length && /^\s+\S/.test(fmLines[i])) {
        cont.push(fmLines[i].trim());
        i++;
      }
      const value = cont.join(' ');
      if (key === 'name' && value) result.name = value;
      if (key === 'description') result.description = value;
    } else {
      // Empty value after colon; collect indented plain lines if any (not list/map)
      const cont = [];
      while (i < fmLines.length && /^\s+\S/.test(fmLines[i])) {
        const trimmed = fmLines[i].trim();
        if (trimmed.startsWith('- ') || /^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(trimmed)) {
          break;
        }
        cont.push(trimmed);
        i++;
      }
      if (cont.length > 0) {
        const value = cont.join(' ');
        if (key === 'name' && value) result.name = value;
        if (key === 'description') result.description = value;
      }
    }
  }

  return result;
}
