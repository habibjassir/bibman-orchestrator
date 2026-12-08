#[derive(Debug, Clone)]
pub struct Regex {
    root: Node,
    case_insensitive: bool,
}

#[derive(Debug, Clone)]
enum Node {
    Empty,
    Seq(Vec<Node>),
    Alt(Vec<Node>),
    Repeat {
        inner: Box<Node>,
        min: usize,
        max: Option<usize>,
        greedy: bool,
    },
    Literal(char),
    AnyChar,
    Shorthand(ShorthandKind),
    Class {
        negated: bool,
        items: Vec<ClassItem>,
    },
    Anchor(AnchorKind),
}

#[derive(Debug, Clone, Copy)]
enum ShorthandKind {
    Space,
    NotSpace,
    Word,
    NotWord,
    Digit,
    NotDigit,
}

#[derive(Debug, Clone, Copy)]
enum AnchorKind {
    Start,
    End,
    WordBoundary,
    NotWordBoundary,
}

#[derive(Debug, Clone)]
enum ClassItem {
    Single(char),
    Range(char, char),
    Shorthand(ShorthandKind),
}

impl Regex {
    pub fn compile(pattern: &str, flags: &str) -> Result<Self, String> {
        let mut case_insensitive = false;
        for f in flags.chars() {
            match f {
                'i' => case_insensitive = true,
                'g' | 'm' | 'u' => {}
                other => return Err(format!("Unsupported regex flag '{}'", other)),
            }
        }
        let chars: Vec<char> = pattern.chars().collect();
        let mut parser = RegexParser { chars: &chars, pos: 0 };
        let root = parser.parse_alt()?;
        if parser.pos != chars.len() {
            return Err(format!("Unexpected token '{}' in regex at {}", chars[parser.pos], parser.pos));
        }
        Ok(Self { root, case_insensitive })
    }

    pub fn is_match(&self, haystack: &str) -> bool {
        let chars: Vec<char> = haystack.chars().collect();
        for start in 0..=chars.len() {
            if self.match_node(&self.root, &chars, start, &|_| true) {
                return true;
            }
        }
        false
    }

    fn match_node<'a>(
        &self,
        node: &'a Node,
        chars: &[char],
        pos: usize,
        cont: &dyn Fn(usize) -> bool,
    ) -> bool {
        match node {
            Node::Empty => cont(pos),
            Node::Literal(expected) => {
                if pos < chars.len() && self.char_eq(chars[pos], *expected) {
                    cont(pos + 1)
                } else {
                    false
                }
            }
            Node::AnyChar => {
                if pos < chars.len() && chars[pos] != '\n' && chars[pos] != '\r' {
                    cont(pos + 1)
                } else {
                    false
                }
            }
            Node::Shorthand(kind) => {
                if pos < chars.len() && match_shorthand(*kind, chars[pos]) {
                    cont(pos + 1)
                } else {
                    false
                }
            }
            Node::Class { negated, items } => {
                if pos < chars.len() && self.match_class(*negated, items, chars[pos]) {
                    cont(pos + 1)
                } else {
                    false
                }
            }
            Node::Anchor(kind) => {
                let ok = match kind {
                    AnchorKind::Start => pos == 0,
                    AnchorKind::End => pos == chars.len(),
                    AnchorKind::WordBoundary => is_word_boundary(chars, pos),
                    AnchorKind::NotWordBoundary => !is_word_boundary(chars, pos),
                };
                ok && cont(pos)
            }
            Node::Seq(nodes) => self.match_seq(nodes, chars, pos, cont),
            Node::Alt(branches) => {
                for branch in branches {
                    if self.match_node(branch, chars, pos, cont) {
                        return true;
                    }
                }
                false
            }
            Node::Repeat {
                inner,
                min,
                max,
                greedy,
            } => self.match_repeat(inner, *min, *max, *greedy, 0, chars, pos, cont),
        }
    }

    fn match_seq<'a>(
        &self,
        nodes: &'a [Node],
        chars: &[char],
        pos: usize,
        cont: &dyn Fn(usize) -> bool,
    ) -> bool {
        if nodes.is_empty() {
            return cont(pos);
        }
        let first = &nodes[0];
        let rest = &nodes[1..];
        self.match_node(first, chars, pos, &|next_pos| {
            self.match_seq(rest, chars, next_pos, cont)
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn match_repeat<'a>(
        &self,
        inner: &'a Node,
        min: usize,
        max: Option<usize>,
        greedy: bool,
        count: usize,
        chars: &[char],
        pos: usize,
        cont: &dyn Fn(usize) -> bool,
    ) -> bool {
        if count < min {
            return self.match_node(inner, chars, pos, &|next_pos| {
                // Prevent infinite zero-width loop if min is huge and nothing advances
                if next_pos == pos && count + 1 >= min {
                    return self.match_repeat(inner, min, max, greedy, count + 1, chars, next_pos, cont);
                }
                self.match_repeat(inner, min, max, greedy, count + 1, chars, next_pos, cont)
            });
        }
        if let Some(m) = max {
            if count >= m {
                return cont(pos);
            }
        }
        if greedy {
            let matched_more = self.match_node(inner, chars, pos, &|next_pos| {
                if next_pos == pos {
                    return false;
                }
                self.match_repeat(inner, min, max, greedy, count + 1, chars, next_pos, cont)
            });
            matched_more || cont(pos)
        } else {
            if cont(pos) {
                return true;
            }
            self.match_node(inner, chars, pos, &|next_pos| {
                if next_pos == pos {
                    return false;
                }
                self.match_repeat(inner, min, max, greedy, count + 1, chars, next_pos, cont)
            })
        }
    }

    fn char_eq(&self, a: char, b: char) -> bool {
        if a == b {
            return true;
        }
        if self.case_insensitive {
            return a.to_ascii_lowercase() == b.to_ascii_lowercase();
        }
        false
    }

    fn match_class(&self, negated: bool, items: &[ClassItem], ch: char) -> bool {
        let mut matched = false;
        for item in items {
            let hit = match item {
                ClassItem::Single(c) => self.char_eq(ch, *c),
                ClassItem::Range(lo, hi) => {
                    if self.case_insensitive {
                        let lc = ch.to_ascii_lowercase();
                        lc >= lo.to_ascii_lowercase() && lc <= hi.to_ascii_lowercase()
                    } else {
                        ch >= *lo && ch <= *hi
                    }
                }
                ClassItem::Shorthand(kind) => match_shorthand(*kind, ch),
            };
            if hit {
                matched = true;
                break;
            }
        }
        if negated { !matched } else { matched }
    }
}

fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

fn is_word_boundary(chars: &[char], pos: usize) -> bool {
    let left = pos > 0 && is_word_char(chars[pos - 1]);
    let right = pos < chars.len() && is_word_char(chars[pos]);
    left != right
}

fn match_shorthand(kind: ShorthandKind, ch: char) -> bool {
    match kind {
        ShorthandKind::Space => ch.is_whitespace(),
        ShorthandKind::NotSpace => !ch.is_whitespace(),
        ShorthandKind::Word => is_word_char(ch),
        ShorthandKind::NotWord => !is_word_char(ch),
        ShorthandKind::Digit => ch.is_ascii_digit(),
        ShorthandKind::NotDigit => !ch.is_ascii_digit(),
    }
}

struct RegexParser<'a> {
    chars: &'a [char],
    pos: usize,
}

impl<'a> RegexParser<'a> {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }

    fn parse_alt(&mut self) -> Result<Node, String> {
        let mut branches = vec![self.parse_seq()?];
        while self.peek() == Some('|') {
            self.pos += 1;
            branches.push(self.parse_seq()?);
        }
        if branches.len() == 1 {
            Ok(branches.pop().unwrap())
        } else {
            Ok(Node::Alt(branches))
        }
    }

    fn parse_seq(&mut self) -> Result<Node, String> {
        let mut nodes = Vec::new();
        while let Some(ch) = self.peek() {
            if ch == ')' || ch == '|' {
                break;
            }
            let atom = self.parse_atom()?;
            let quantified = self.parse_quantifier(atom)?;
            nodes.push(quantified);
        }
        match nodes.len() {
            0 => Ok(Node::Empty),
            1 => Ok(nodes.pop().unwrap()),
            _ => Ok(Node::Seq(nodes)),
        }
    }

    fn parse_atom(&mut self) -> Result<Node, String> {
        let ch = self.peek().ok_or_else(|| "Unexpected end of regex".to_string())?;
        match ch {
            '*' | '+' | '?' => Err(format!("Dangling quantifier '{}' at {}", ch, self.pos)),
            '^' => {
                self.pos += 1;
                Ok(Node::Anchor(AnchorKind::Start))
            }
            '$' => {
                self.pos += 1;
                Ok(Node::Anchor(AnchorKind::End))
            }
            '.' => {
                self.pos += 1;
                Ok(Node::AnyChar)
            }
            '(' => self.parse_group(),
            '[' => self.parse_class(),
            '\\' => self.parse_escape(),
            _ => {
                self.pos += 1;
                Ok(Node::Literal(ch))
            }
        }
    }

    fn parse_group(&mut self) -> Result<Node, String> {
        self.pos += 1; // '('
        if self.chars.get(self.pos..self.pos + 2) == Some(&['?', ':']) {
            self.pos += 2;
        }
        let inner = self.parse_alt()?;
        if self.peek() != Some(')') {
            return Err("Unclosed group '(' in regex".to_string());
        }
        self.pos += 1;
        Ok(inner)
    }

    fn parse_escape(&mut self) -> Result<Node, String> {
        self.pos += 1; // '\'
        let esc = self.peek().ok_or_else(|| "Trailing backslash in regex".to_string())?;
        self.pos += 1;
        match esc {
            'b' => Ok(Node::Anchor(AnchorKind::WordBoundary)),
            'B' => Ok(Node::Anchor(AnchorKind::NotWordBoundary)),
            's' => Ok(Node::Shorthand(ShorthandKind::Space)),
            'S' => Ok(Node::Shorthand(ShorthandKind::NotSpace)),
            'w' => Ok(Node::Shorthand(ShorthandKind::Word)),
            'W' => Ok(Node::Shorthand(ShorthandKind::NotWord)),
            'd' => Ok(Node::Shorthand(ShorthandKind::Digit)),
            'D' => Ok(Node::Shorthand(ShorthandKind::NotDigit)),
            'n' => Ok(Node::Literal('\n')),
            'r' => Ok(Node::Literal('\r')),
            't' => Ok(Node::Literal('\t')),
            other => Ok(Node::Literal(other)),
        }
    }

    fn parse_class(&mut self) -> Result<Node, String> {
        self.pos += 1; // '['
        let negated = if self.peek() == Some('^') {
            self.pos += 1;
            true
        } else {
            false
        };

        let mut items = Vec::new();
        let mut first = true;
        while let Some(ch) = self.peek() {
            if ch == ']' && !first {
                self.pos += 1;
                return Ok(Node::Class { negated, items });
            }
            first = false;
            let start_item = self.parse_class_atom()?;
            if self.peek() == Some('-') && self.chars.get(self.pos + 1).copied() != Some(']') {
                if let ClassAtom::Char(lo) = start_item {
                    self.pos += 1; // '-'
                    let end_atom = self.parse_class_atom()?;
                    match end_atom {
                        ClassAtom::Char(hi) => {
                            if lo > hi {
                                return Err(format!("Out-of-order range {}-{} in character class", lo, hi));
                            }
                            items.push(ClassItem::Range(lo, hi));
                        }
                        ClassAtom::Shorthand(sk) => {
                            items.push(ClassItem::Single(lo));
                            items.push(ClassItem::Single('-'));
                            items.push(ClassItem::Shorthand(sk));
                        }
                    }
                    continue;
                }
            }
            match start_item {
                ClassAtom::Char(c) => items.push(ClassItem::Single(c)),
                ClassAtom::Shorthand(sk) => items.push(ClassItem::Shorthand(sk)),
            }
        }
        Err("Unclosed character class '[' in regex".to_string())
    }

    fn parse_class_atom(&mut self) -> Result<ClassAtom, String> {
        let ch = self.peek().ok_or_else(|| "Unclosed character class".to_string())?;
        self.pos += 1;
        if ch != '\\' {
            return Ok(ClassAtom::Char(ch));
        }
        let esc = self.peek().ok_or_else(|| "Trailing backslash in character class".to_string())?;
        self.pos += 1;
        match esc {
            's' => Ok(ClassAtom::Shorthand(ShorthandKind::Space)),
            'S' => Ok(ClassAtom::Shorthand(ShorthandKind::NotSpace)),
            'w' => Ok(ClassAtom::Shorthand(ShorthandKind::Word)),
            'W' => Ok(ClassAtom::Shorthand(ShorthandKind::NotWord)),
            'd' => Ok(ClassAtom::Shorthand(ShorthandKind::Digit)),
            'D' => Ok(ClassAtom::Shorthand(ShorthandKind::NotDigit)),
            'n' => Ok(ClassAtom::Char('\n')),
            'r' => Ok(ClassAtom::Char('\r')),
            't' => Ok(ClassAtom::Char('\t')),
            other => Ok(ClassAtom::Char(other)),
        }
    }

    fn parse_quantifier(&mut self, inner: Node) -> Result<Node, String> {
        let (min, max) = match self.peek() {
            Some('*') => {
                self.pos += 1;
                (0, None)
            }
            Some('+') => {
                self.pos += 1;
                (1, None)
            }
            Some('?') => {
                self.pos += 1;
                (0, Some(1))
            }
            Some('{') => {
                if let Some((min_v, max_v, new_pos)) = self.try_parse_brace_quantifier() {
                    self.pos = new_pos;
                    (min_v, max_v)
                } else {
                    return Ok(inner);
                }
            }
            _ => return Ok(inner),
        };

        if matches!(inner, Node::Anchor(_)) {
            return Err("Quantifier cannot follow an anchor".to_string());
        }

        let greedy = if self.peek() == Some('?') {
            self.pos += 1;
            false
        } else {
            true
        };

        Ok(Node::Repeat {
            inner: Box::new(inner),
            min,
            max,
            greedy,
        })
    }

    fn try_parse_brace_quantifier(&self) -> Option<(usize, Option<usize>, usize)> {
        let mut p = self.pos + 1;
        let min_start = p;
        while p < self.chars.len() && self.chars[p].is_ascii_digit() {
            p += 1;
        }
        if p == min_start {
            return None;
        }
        let min_str: String = self.chars[min_start..p].iter().collect();
        let min_val = min_str.parse::<usize>().ok()?;
        if p >= self.chars.len() {
            return None;
        }
        if self.chars[p] == '}' {
            return Some((min_val, Some(min_val), p + 1));
        }
        if self.chars[p] != ',' {
            return None;
        }
        p += 1;
        if p < self.chars.len() && self.chars[p] == '}' {
            return Some((min_val, None, p + 1));
        }
        let max_start = p;
        while p < self.chars.len() && self.chars[p].is_ascii_digit() {
            p += 1;
        }
        if p == max_start || p >= self.chars.len() || self.chars[p] != '}' {
            return None;
        }
        let max_str: String = self.chars[max_start..p].iter().collect();
        let max_val = max_str.parse::<usize>().ok()?;
        if max_val < min_val {
            return None;
        }
        Some((min_val, Some(max_val), p + 1))
    }
}

enum ClassAtom {
    Char(char),
    Shorthand(ShorthandKind),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_patterns() {
        assert!(Regex::compile("[unclosed", "").is_err());
        assert!(Regex::compile("(unclosed", "").is_err());
        assert!(Regex::compile("*invalid", "").is_err());
        assert!(Regex::compile("abc\\", "").is_err());
    }

    #[test]
    fn matches_all_protocol_anticheat_patterns() {
        let cases = [
            ("\\b(?:it|test|describe|context)\\.skip\\s*\\(|\\b(?:xit|xtest|xdescribe)\\s*\\(", "it.skip('x', () => {})", "skips()"),
            ("\\b(?:it|test|describe)\\.only\\s*\\(", "describe.only('x', () => {})", "readonly()"),
            ("\\b(?:TODO|FIXME|XXX)\\b", "// TODO: fix", "MYTODO"),
            ("@ts-ignore\\b", "// @ts-ignore", "// @ts-ignored"),
            ("\\bas\\s+any\\b", "const x = (y as any);", "const x = as_any;"),
            ("eslint-disable(?:-next-line|-line)?\\b", "// eslint-disable-next-line", "// eslint-disabled"),
            ("#\\s*type:\\s*ignore\\b", "x = 1  # type: ignore", "x = 1 # type: ignored"),
            ("@pytest\\.mark\\.skip\\b|pytest\\.skip\\s*\\(", "@pytest.mark.skip", "@pytest.mark.skipif"),
            ("\\bunsafe\\s*\\{", "pub fn f() { unsafe { 1 } }", "let unsafe_val = 1;"),
            ("#!?\\s*\\[\\s*allow\\s*\\(", "#[allow(dead_code)]", "#[derive(Debug)]"),
            ("\\b(?:todo|unimplemented)!\\s*\\(", "todo!();", "todo_list()"),
            ("\\/\\/\\s*nolint\\b", "x := 1 // nolint", "// nolinted"),
            ("@(?:Disabled|Ignore)\\b", "@Disabled", "@DisabledOnOs"),
        ];

        for (pat, pos, neg) in cases {
            let re = Regex::compile(pat, "").expect("compile");
            assert!(re.is_match(pos), "Expected '{}' to match '{}'", pat, pos);
            assert!(!re.is_match(neg), "Expected '{}' NOT to match '{}'", pat, neg);
        }
    }
}
