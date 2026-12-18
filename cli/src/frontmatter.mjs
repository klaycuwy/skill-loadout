// ---------------------------------------------------------------------------
// SKILL.md YAML frontmatter parser (tolerant, zero dependencies)
// ---------------------------------------------------------------------------

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === '\\' && i + 1 < s.length - 1) {
        const next = s[i + 1];
        if (next === 'n') { out += '\n'; i++; }
        else if (next === 'r') { out += '\r'; i++; }
        else if (next === 't') { out += '\t'; i++; }
        else if (next === '"') { out += '"'; i++; }
        else if (next === '\\') { out += '\\'; i++; }
        else { out += next; i++; }
      } else {
        out += s[i];
      }
    }
    return out;
  }
  // Strip inline comment preceded by whitespace on unquoted scalar
  const commentIdx = s.search(/\s+#/);
  return (commentIdx >= 0 ? s.slice(0, commentIdx) : s).trim();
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

    // Plain or quoted value (possibly with indented continuation lines for plain scalars)
    if (rest.length > 0) {
      let value = unquoteYamlScalar(rest);
      const isQuoted = (rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"));
      if (!isQuoted) {
        const cont = [value];
        while (i < fmLines.length && /^\s+\S/.test(fmLines[i])) {
          cont.push(fmLines[i].trim());
          i++;
        }
        value = cont.join(' ');
      }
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
