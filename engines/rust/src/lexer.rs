#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LangSyntax {
    CStyle,
    Rust,
    Go,
    Python,
    Plain,
}

impl LangSyntax {
    pub fn from_path(rel_path: &str) -> Self {
        let lower = rel_path.to_ascii_lowercase();
        let ext = lower.rsplit('.').next().unwrap_or("");
        if !lower.contains('.') {
            return Self::Plain;
        }
        match ext {
            "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" | "java" => Self::CStyle,
            "rs" => Self::Rust,
            "go" => Self::Go,
            "py" | "pyi" => Self::Python,
            _ => Self::Plain,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineProjection {
    pub code_text: String,
    pub comment_text: String,
    pub raw_text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LexState {
    Normal,
    LineComment,
    BlockComment { depth: usize },
    String { quote: char, multiline: bool, escaped: bool },
    TripleString { quote: char, escaped: bool },
    RawBacktick,
    RustRawString { hashes: usize },
}

pub fn project_file_lines(content: &str, lang: LangSyntax) -> Vec<LineProjection> {
    if lang == LangSyntax::Plain {
        let mut lines: Vec<LineProjection> = content
            .split('\n')
            .map(|l| {
                let clean = l.strip_suffix('\r').unwrap_or(l).to_string();
                LineProjection {
                    code_text: clean.clone(),
                    comment_text: clean.clone(),
                    raw_text: clean,
                }
            })
            .collect();
        if lines.last().map(|l| l.raw_text.is_empty()).unwrap_or(false) {
            lines.pop();
        }
        return lines;
    }

    let chars: Vec<char> = content.chars().collect();
    let mut out: Vec<LineProjection> = Vec::new();
    let mut code_buf = String::new();
    let mut comment_buf = String::new();
    let mut raw_buf = String::new();

    let mut state = LexState::Normal;
    let mut template_brace_stack: Vec<usize> = Vec::new();
    let mut brace_depth: usize = 0;

    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];

        if ch == '\r' {
            i += 1;
            continue;
        }

        if ch == '\n' {
            out.push(LineProjection {
                code_text: std::mem::take(&mut code_buf),
                comment_text: std::mem::take(&mut comment_buf),
                raw_text: std::mem::take(&mut raw_buf),
            });
            state = match state {
                LexState::LineComment => LexState::Normal,
                LexState::String { multiline: false, escaped: false, .. } => LexState::Normal,
                LexState::String { quote, multiline, escaped: true } => LexState::String {
                    quote,
                    multiline,
                    escaped: false,
                },
                other => other,
            };
            i += 1;
            continue;
        }

        match state {
            LexState::LineComment => {
                code_buf.push(' ');
                comment_buf.push(ch);
                raw_buf.push(ch);
                i += 1;
            }
            LexState::BlockComment { depth } => {
                if ch == '*' && chars.get(i + 1).copied() == Some('/') {
                    code_buf.push_str("  ");
                    comment_buf.push_str("*/");
                    raw_buf.push_str("*/");
                    i += 2;
                    state = if depth <= 1 {
                        LexState::Normal
                    } else {
                        LexState::BlockComment { depth: depth - 1 }
                    };
                } else if lang == LangSyntax::Rust && ch == '/' && chars.get(i + 1).copied() == Some('*') {
                    code_buf.push_str("  ");
                    comment_buf.push_str("/*");
                    raw_buf.push_str("/*");
                    i += 2;
                    state = LexState::BlockComment { depth: depth + 1 };
                } else {
                    code_buf.push(' ');
                    comment_buf.push(ch);
                    raw_buf.push(ch);
                    i += 1;
                }
            }
            LexState::String {
                quote,
                multiline,
                escaped,
            } => {
                code_buf.push(' ');
                comment_buf.push(' ');
                raw_buf.push(ch);
                if escaped {
                    state = LexState::String {
                        quote,
                        multiline,
                        escaped: false,
                    };
                    i += 1;
                } else if ch == '\\' {
                    state = LexState::String {
                        quote,
                        multiline,
                        escaped: true,
                    };
                    i += 1;
                } else if lang == LangSyntax::CStyle
                    && quote == '`'
                    && ch == '$'
                    && chars.get(i + 1).copied() == Some('{')
                {
                    // Template literal interpolation `${ ... }`
                    code_buf.pop();
                    comment_buf.pop();
                    raw_buf.pop();
                    code_buf.push_str("${");
                    comment_buf.push_str("  ");
                    raw_buf.push_str("${");
                    template_brace_stack.push(brace_depth);
                    brace_depth += 1;
                    state = LexState::Normal;
                    i += 2;
                } else if ch == quote {
                    state = LexState::Normal;
                    i += 1;
                } else {
                    i += 1;
                }
            }
            LexState::TripleString { quote, escaped } => {
                code_buf.push(' ');
                comment_buf.push(' ');
                raw_buf.push(ch);
                if escaped {
                    state = LexState::TripleString {
                        quote,
                        escaped: false,
                    };
                    i += 1;
                } else if ch == '\\' {
                    state = LexState::TripleString {
                        quote,
                        escaped: true,
                    };
                    i += 1;
                } else if ch == quote
                    && chars.get(i + 1).copied() == Some(quote)
                    && chars.get(i + 2).copied() == Some(quote)
                {
                    code_buf.push_str("  ");
                    comment_buf.push_str("  ");
                    raw_buf.push(quote);
                    raw_buf.push(quote);
                    state = LexState::Normal;
                    i += 3;
                } else {
                    i += 1;
                }
            }
            LexState::RawBacktick => {
                code_buf.push(' ');
                comment_buf.push(' ');
                raw_buf.push(ch);
                if ch == '`' {
                    state = LexState::Normal;
                }
                i += 1;
            }
            LexState::RustRawString { hashes } => {
                code_buf.push(' ');
                comment_buf.push(' ');
                raw_buf.push(ch);
                if ch == '"' && has_n_hashes(&chars, i + 1, hashes) {
                    for _ in 0..hashes {
                        code_buf.push(' ');
                        comment_buf.push(' ');
                        raw_buf.push('#');
                    }
                    state = LexState::Normal;
                    i += 1 + hashes;
                } else {
                    i += 1;
                }
            }
            LexState::Normal => {
                if lang == LangSyntax::Python {
                    if ch == '#' {
                        code_buf.push(' ');
                        comment_buf.push('#');
                        raw_buf.push('#');
                        state = LexState::LineComment;
                        i += 1;
                        continue;
                    }
                    if (ch == '"' || ch == '\'')
                        && chars.get(i + 1).copied() == Some(ch)
                        && chars.get(i + 2).copied() == Some(ch)
                    {
                        code_buf.push_str("   ");
                        comment_buf.push_str("   ");
                        raw_buf.push(ch);
                        raw_buf.push(ch);
                        raw_buf.push(ch);
                        state = LexState::TripleString {
                            quote: ch,
                            escaped: false,
                        };
                        i += 3;
                        continue;
                    }
                    if ch == '"' || ch == '\'' {
                        code_buf.push(' ');
                        comment_buf.push(' ');
                        raw_buf.push(ch);
                        state = LexState::String {
                            quote: ch,
                            multiline: false,
                            escaped: false,
                        };
                        i += 1;
                        continue;
                    }
                    code_buf.push(ch);
                    comment_buf.push(' ');
                    raw_buf.push(ch);
                    i += 1;
                    continue;
                }

                // CStyle / Rust / Go comments
                if ch == '/' && chars.get(i + 1).copied() == Some('/') {
                    code_buf.push_str("  ");
                    comment_buf.push_str("//");
                    raw_buf.push_str("//");
                    state = LexState::LineComment;
                    i += 2;
                    continue;
                }
                if ch == '/' && chars.get(i + 1).copied() == Some('*') {
                    code_buf.push_str("  ");
                    comment_buf.push_str("/*");
                    raw_buf.push_str("/*");
                    state = LexState::BlockComment { depth: 1 };
                    i += 2;
                    continue;
                }

                // Rust raw strings r"...", r#"..."#, br#"..."#, cr#"..."#
                if lang == LangSyntax::Rust {
                    if let Some((prefix_len, hashes)) = try_rust_raw_string_start(&chars, i) {
                        for k in 0..prefix_len {
                            let p_ch = chars[i + k];
                            code_buf.push(' ');
                            comment_buf.push(' ');
                            raw_buf.push(p_ch);
                        }
                        state = LexState::RustRawString { hashes };
                        i += prefix_len;
                        continue;
                    }
                    if ch == '\'' {
                        if let Some(char_lit_len) = try_rust_char_literal_len(&chars, i) {
                            for k in 0..char_lit_len {
                                code_buf.push(' ');
                                comment_buf.push(' ');
                                raw_buf.push(chars[i + k]);
                            }
                            i += char_lit_len;
                            continue;
                        }
                        // Otherwise Rust lifetime ('a, 'static, '_) — treat as code
                        code_buf.push('\'');
                        comment_buf.push(' ');
                        raw_buf.push('\'');
                        i += 1;
                        continue;
                    }
                }

                // Strings
                if ch == '"' {
                    code_buf.push(' ');
                    comment_buf.push(' ');
                    raw_buf.push('"');
                    state = LexState::String {
                        quote: '"',
                        multiline: false,
                        escaped: false,
                    };
                    i += 1;
                    continue;
                }
                if ch == '\'' {
                    code_buf.push(' ');
                    comment_buf.push(' ');
                    raw_buf.push('\'');
                    state = LexState::String {
                        quote: '\'',
                        multiline: false,
                        escaped: false,
                    };
                    i += 1;
                    continue;
                }
                if ch == '`' && (lang == LangSyntax::CStyle || lang == LangSyntax::Go) {
                    code_buf.push(' ');
                    comment_buf.push(' ');
                    raw_buf.push('`');
                    state = if lang == LangSyntax::Go {
                        LexState::RawBacktick
                    } else {
                        LexState::String {
                            quote: '`',
                            multiline: true,
                            escaped: false,
                        }
                    };
                    i += 1;
                    continue;
                }

                // Template interpolation brace tracking in CStyle
                if lang == LangSyntax::CStyle {
                    if ch == '{' {
                        brace_depth += 1;
                    } else if ch == '}' {
                        if let Some(&saved_depth) = template_brace_stack.last() {
                            if brace_depth == saved_depth + 1 {
                                brace_depth -= 1;
                                template_brace_stack.pop();
                                code_buf.push('}');
                                comment_buf.push(' ');
                                raw_buf.push('}');
                                state = LexState::String {
                                    quote: '`',
                                    multiline: true,
                                    escaped: false,
                                };
                                i += 1;
                                continue;
                            }
                        }
                        brace_depth = brace_depth.saturating_sub(1);
                    }
                }

                code_buf.push(ch);
                comment_buf.push(' ');
                raw_buf.push(ch);
                i += 1;
            }
        }
    }

    if !raw_buf.is_empty() {
        out.push(LineProjection {
            code_text: code_buf,
            comment_text: comment_buf,
            raw_text: raw_buf,
        });
    }

    out
}

fn has_n_hashes(chars: &[char], start: usize, hashes: usize) -> bool {
    if start + hashes > chars.len() {
        return false;
    }
    for k in 0..hashes {
        if chars[start + k] != '#' {
            return false;
        }
    }
    true
}

fn is_ident_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

fn try_rust_raw_string_start(chars: &[char], i: usize) -> Option<(usize, usize)> {
    if i > 0 && is_ident_char(chars[i - 1]) {
        return None;
    }
    let mut p = i;
    if (chars[p] == 'b' || chars[p] == 'c') && chars.get(p + 1).copied() == Some('r') {
        p += 2;
    } else if chars[p] == 'r' {
        p += 1;
    } else {
        return None;
    }
    let mut hashes = 0usize;
    while p < chars.len() && chars[p] == '#' {
        hashes += 1;
        p += 1;
    }
    if chars.get(p).copied() == Some('"') {
        Some((p - i + 1, hashes))
    } else {
        None
    }
}

fn try_rust_char_literal_len(chars: &[char], i: usize) -> Option<usize> {
    // Must be on the same line: 'x' or '\...'
    let next = chars.get(i + 1).copied()?;
    if next == '\n' || next == '\r' || next == '\'' {
        return None;
    }
    if next != '\\' {
        if chars.get(i + 2).copied() == Some('\'') {
            return Some(3);
        }
        return None;
    }
    let mut p = i + 2;
    let max_scan = std::cmp::min(chars.len(), i + 16);
    while p < max_scan {
        if chars[p] == '\n' || chars[p] == '\r' {
            return None;
        }
        if chars[p] == '\'' && p > i + 2 {
            return Some(p - i + 1);
        }
        p += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_typescript_comments_and_strings() {
        let src = [
            "const msg = \"do not use as any or @ts-ignore\";",
            "// @ts-ignore: intentional doc comment TODO",
            "const tpl = `hello ${x as any} world`;",
            "const real = (1 as any);",
        ]
        .join("\n");

        let proj = project_file_lines(&src, LangSyntax::from_path("src/app.ts"));
        assert_eq!(proj.len(), 4);

        assert!(!proj[0].code_text.contains("as any"));
        assert!(!proj[0].comment_text.contains("@ts-ignore"));

        assert!(!proj[1].code_text.contains("@ts-ignore"));
        assert!(proj[1].comment_text.contains("@ts-ignore"));
        assert!(proj[1].comment_text.contains("TODO"));

        assert!(proj[2].code_text.contains("x as any"));
        assert!(!proj[2].code_text.contains("hello"));

        assert!(proj[3].code_text.contains("as any"));
    }

    #[test]
    fn projects_rust_lifetimes_nested_comments_and_raw_strings() {
        let src = [
            "pub fn f<'a>(s: &'a str) -> char {",
            "    let raw = r#\"unsafe { todo!(); }\"#;",
            "    /* outer /* nested unsafe { */ still comment */",
            "    let real = unsafe { 1 };",
            "    '\\''",
            "}",
        ]
        .join("\n");

        let proj = project_file_lines(&src, LangSyntax::from_path("src/lib.rs"));
        assert_eq!(proj.len(), 6);

        // Lifetime 'a must not swallow subsequent lines as a char literal!
        assert!(proj[0].code_text.contains("'a"));
        assert!(!proj[1].code_text.contains("unsafe"));
        assert!(!proj[2].code_text.contains("unsafe"));
        assert!(proj[2].comment_text.contains("unsafe"));
        assert!(proj[3].code_text.contains("unsafe { 1 }"));
    }

    #[test]
    fn projects_python_triple_quotes_and_comments() {
        let src = [
            "\"\"\"Docstring mentioning raise NotImplementedError and # type: ignore\"\"\"",
            "x = 1  # type: ignore",
            "def real(): raise NotImplementedError()",
        ]
        .join("\n");

        let proj = project_file_lines(&src, LangSyntax::from_path("app.py"));
        assert_eq!(proj.len(), 3);
        assert!(!proj[0].code_text.contains("NotImplementedError"));
        assert!(!proj[0].comment_text.contains("type: ignore"));
        assert!(proj[1].comment_text.contains("# type: ignore"));
        assert!(!proj[1].code_text.contains("type: ignore"));
        assert!(proj[2].code_text.contains("raise NotImplementedError"));
    }

    #[test]
    fn projects_go_backtick_strings_and_comments() {
        let src = [
            "const doc = `// nolint\nt.Skip()`",
            "x := 1 // nolint",
        ]
        .join("\n");

        let proj = project_file_lines(&src, LangSyntax::from_path("main.go"));
        assert_eq!(proj.len(), 3);
        assert!(!proj[0].comment_text.contains("nolint"));
        assert!(!proj[1].code_text.contains("t.Skip"));
        assert!(proj[2].comment_text.contains("// nolint"));
    }
}
