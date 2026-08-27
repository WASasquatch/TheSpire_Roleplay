import "./helpers/env.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  composerDocPlainText,
  htmlClipboardToComposerDoc,
  normalizeComposerDoc,
  parseChatMarkdown,
  serializeComposerDoc,
  type ComposerDoc,
  type ComposerInlineMark,
  type ComposerLine,
  type ComposerLineKind,
  type ComposerSpan,
} from "@thekeep/shared";

/**
 * The composer's WYSIWYG editor serializes to the SAME markdown a
 * textarea would have sent (the wire format is frozen), so the
 * serializer/parser pair carries the correctness burden:
 *
 *   1. plain text — slash commands, tokens, NBSP names, leading
 *      whitespace — must round-trip BYTE-identically (identity
 *      serialization; the command pipeline never sees a change),
 *   2. parse(serialize(doc)) must reproduce the document over the
 *      supported mark set (what you see is what the recipient's
 *      renderer shows),
 *   3. the serialized length is the wire truth the 0/4000 counter and
 *      the TOO_LONG gate count,
 *   4. pasted HTML maps onto the supported mark set only.
 */

function doc(...lines: ComposerLine[]): ComposerDoc {
  return { lines };
}
function line(kind: ComposerLineKind, ...spans: ComposerSpan[]): ComposerLine {
  return { kind, spans };
}
function t(text: string, marks?: ComposerInlineMark[], extra?: Partial<ComposerSpan>): ComposerSpan {
  const s: ComposerSpan = { text };
  if (marks?.length) s.marks = marks;
  if (extra?.link) s.link = extra.link;
  if (extra?.color) s.color = extra.color;
  return s;
}

function assertRoundTrip(d: ComposerDoc, msg?: string) {
  const wire = serializeComposerDoc(d);
  const back = parseChatMarkdown(wire);
  assert.deepEqual(
    normalizeComposerDoc(back),
    normalizeComposerDoc(d),
    msg ?? `round-trip failed for wire: ${JSON.stringify(wire)}`,
  );
}

describe("identity serialization (plain text is byte-exact)", () => {
  const NBSP = " ";
  const cases = [
    "/me waves at everyone",
    `/whisper The${NBSP}Watcher meet me at the gate`,
    `/give The${NBSP}Doctor 2 gold coin`,
    "/duel @cid:abc123XYZ",
    " :O", // leading space is the ':' shortcut escape — must survive
    "@cid:abc123 hello there",
    ":smile_big:3: and a plain :P",
    "//literal slash",
    "2 * 3 * 4 = 24",
    "snake_case_var stays flat",
    "a || b (lone pipes)",
    "unclosed **bold and *italic",
    "trailing backslash \\",
    "\\*escaped\\* stays literal-with-backslashes",
    "line one\nline two\n\nline four",
    "> quoted line stays as typed",
    "- dashed line stays as typed",
    "http://example.com/a_(b)_c bare autolink",
    "ends with newline\n",
  ];
  for (const s of cases) {
    test(JSON.stringify(s), () => {
      assert.equal(serializeComposerDoc(parseChatMarkdown(s)), s);
    });
  }
});

describe("mark serialization (canonical wire forms)", () => {
  test("simple marks", () => {
    assert.equal(serializeComposerDoc(doc(line("text", t("hi", ["bold"])))), "**hi**");
    assert.equal(serializeComposerDoc(doc(line("text", t("hi", ["italic"])))), "*hi*");
    assert.equal(serializeComposerDoc(doc(line("text", t("hi", ["strike"])))), "~~hi~~");
    assert.equal(serializeComposerDoc(doc(line("text", t("hi", ["underline"])))), "<u>hi</u>");
    assert.equal(serializeComposerDoc(doc(line("text", t("hi", ["spoiler"])))), "||hi||");
    assert.equal(serializeComposerDoc(doc(line("text", t("hi", ["code"])))), "`hi`");
    assert.equal(
      serializeComposerDoc(doc(line("text", t("hi", [], { link: "https://x.com/a" })))),
      "[hi](https://x.com/a)",
    );
    assert.equal(
      serializeComposerDoc(doc(line("text", t("hi", [], { color: "#a1b2c3" })))),
      '<font color="#a1b2c3">hi</font>',
    );
  });

  test("bold+italic co-extensive uses ***", () => {
    assert.equal(serializeComposerDoc(doc(line("text", t("both", ["bold", "italic"])))), "***both***");
  });

  test("nested runs serialize with the longest run outermost", () => {
    const d = doc(line("text", t("a ", ["bold"]), t("b", ["bold", "italic"]), t(" c", ["bold"])));
    assert.equal(serializeComposerDoc(d), "**a *b* c**");
    assertRoundTrip(d);
  });

  test("whitespace at asterisk-mark edges is expelled outside the delimiters", () => {
    assert.equal(serializeComposerDoc(doc(line("text", t("hi ", ["bold"]), t("there")))), "**hi** there");
    const nbspEdge = doc(line("text", t("hi ", ["italic"]), t("x")));
    assert.equal(serializeComposerDoc(nbspEdge), "*hi* x");
  });

  test("colliding content falls back to HTML aliases the renderer accepts", () => {
    assert.equal(serializeComposerDoc(doc(line("text", t("a**b", ["bold"])))), "<b>a**b</b>");
    assert.equal(serializeComposerDoc(doc(line("text", t("a*b", ["italic"])))), "<i>a*b</i>");
    assert.equal(serializeComposerDoc(doc(line("text", t("a~~b", ["strike"])))), "<s>a~~b</s>");
    assert.equal(serializeComposerDoc(doc(line("text", t("a`b", ["code"])))), "<code>a`b</code>");
  });

  test("spoiler with || content drops the mark instead of emitting a misparse", () => {
    assert.equal(serializeComposerDoc(doc(line("text", t("a||b", ["spoiler"])))), "a||b");
  });

  test("link with ] in the label or ) in the URL drops the link", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("a]b", [], { link: "https://x.com" })))),
      "a]b",
    );
    assert.equal(
      serializeComposerDoc(doc(line("text", t("ok", [], { link: "https://x.com/a)b" })))),
      "ok",
    );
  });

  test("quote and bullet lines carry their prefixes", () => {
    const d = doc(
      line("quote", t("said ", []), t("boldly", ["bold"])),
      line("bullet", t("first")),
      line("bullet", t("second")),
      line("text", t("plain")),
    );
    assert.equal(serializeComposerDoc(d), "> said **boldly**\n- first\n- second\nplain");
    assertRoundTrip(d);
  });

  test("empty lines survive", () => {
    const d = doc(line("text", t("a")), line("text"), line("text", t("b")));
    assert.equal(serializeComposerDoc(d), "a\n\nb");
    assertRoundTrip(d);
  });
});

describe("round-trip property over the mark set", () => {
  // Deterministic PRNG so a failure reproduces.
  let seed = 0x2f6e2b1;
  function rnd(): number {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return ((seed >>> 0) % 100000) / 100000;
  }
  function pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(rnd() * arr.length)]!;
  }
  const WORDS = ["lore", "spire", "watch", "gate9", "ember", "the watcher", "arc", "x", "dawn patrol"];
  const MARK_SETS: ComposerInlineMark[][] = [
    [], ["bold"], ["italic"], ["underline"], ["strike"], ["spoiler"], ["code"],
    ["bold", "italic"], ["bold", "strike"], ["italic", "underline"],
    ["bold", "italic", "strike"], ["spoiler", "bold"], ["underline", "strike"],
  ];
  const KINDS: ComposerLineKind[] = ["text", "text", "text", "quote", "bullet"];

  function randomSpan(): ComposerSpan {
    const s = t(pick(WORDS), [...pick(MARK_SETS)]);
    const r = rnd();
    if (r < 0.12) s.link = "https://example.com/path";
    else if (r < 0.2) s.color = "#a1b2c3";
    return s;
  }

  test("parse(serialize(doc)) reproduces 300 random docs", () => {
    for (let iter = 0; iter < 300; iter++) {
      const lineCount = 1 + Math.floor(rnd() * 3);
      const lines: ComposerLine[] = [];
      for (let li = 0; li < lineCount; li++) {
        const spanCount = Math.floor(rnd() * 4);
        const spans: ComposerSpan[] = [];
        for (let si = 0; si < spanCount; si++) {
          spans.push(randomSpan());
          // Separate spans so adjacent same-mark runs don't have to merge
          // ambiguously against differently-marked twins.
          if (si < spanCount - 1) spans.push(t(" "));
        }
        lines.push(line(pick(KINDS), ...spans));
      }
      assertRoundTrip(doc(...lines), `iteration ${iter}`);
    }
  });
});

describe("serialized length is the wire truth", () => {
  test("marks add wire length beyond the visible text", () => {
    const d = doc(line("text", t("hello", ["bold"])));
    assert.equal(composerDocPlainText(d), "hello");
    assert.equal(serializeComposerDoc(d).length, "**hello**".length);
  });
  test("a doc whose plain text fits the cap can still exceed it serialized", () => {
    const spans: ComposerSpan[] = [];
    for (let i = 0; i < 500; i++) {
      spans.push(t("abcd", i % 2 === 0 ? ["bold"] : []));
    }
    const d = doc(line("text", ...spans));
    const wire = serializeComposerDoc(d);
    assert.equal(composerDocPlainText(d).length, 2000);
    assert.ok(wire.length === 2000 + 250 * 4, `wire length ${wire.length}`);
    assert.ok(wire.length > 2000);
  });
});

describe("newlines (Enter=send is client-side; Shift+Enter yields \\n)", () => {
  test("multi-line docs serialize with \\n and re-parse to the same lines", () => {
    const d = parseChatMarkdown("first\nsecond");
    assert.equal(d.lines.length, 2);
    assert.equal(serializeComposerDoc(d), "first\nsecond");
  });
  test("blank lines are preserved exactly", () => {
    assert.equal(serializeComposerDoc(parseChatMarkdown("a\n\n\nb")), "a\n\n\nb");
  });
});

describe("command passthrough", () => {
  test("a slash-command draft parses to plain spans (no marks) and serializes identically", () => {
    const s = "/give someone check **this** out";
    const d = parseChatMarkdown(s);
    // The whole command line stays a plain, unmarked span — command
    // drafts hydrate literally, delimiters and all…
    const first = d.lines[0]!.spans[0]!;
    assert.ok(first.text.startsWith("/give someone check"));
    assert.equal(first.marks, undefined);
    // …and the wire is byte-identical.
    assert.equal(serializeComposerDoc(d), s);
  });
  test("underscore names in commands hydrate literally (no italic rewrite)", () => {
    const s = "/w _Shadow_ hi";
    const d = parseChatMarkdown(s);
    assert.equal(d.lines[0]!.spans[0]!.marks, undefined);
    assert.equal(composerDocPlainText(d), s);
    assert.equal(serializeComposerDoc(d), s);
  });
  test("marks on a command line serialize as the visible plain text", () => {
    // Toolbar/inherited marks must never wrap command bytes — the
    // dispatcher needs `/` as the first byte and verbatim args.
    const d = doc(line("text", t("/go the tavern", ["bold"])));
    assert.equal(serializeComposerDoc(d), "/go the tavern");
  });
  test("quote/bullet blocks around a command line drop their prefixes", () => {
    assert.equal(serializeComposerDoc(doc(line("quote", t("/away")))), "/away");
    assert.equal(
      serializeComposerDoc(doc(line("quote", t("/roll 2d6")), line("bullet", t("second")))),
      "/roll 2d6\nsecond",
    );
  });
  test("identity tokens and emoticon tokens stay literal", () => {
    const s = "/duel @cid:aBc-123 :goblin:7:";
    const d = parseChatMarkdown(s);
    assert.equal(composerDocPlainText(d), s);
    assert.equal(serializeComposerDoc(d), s);
  });
});

/**
 * Body-bearing commands are the exception to the identity rule above:
 * part of their argument text IS a message body, rendered through the
 * same inline grammar a say is, so toolbar marks have to reach the wire
 * (they were silently flattened, which read as "the palette colors my
 * words in the box and posts them plain"). What stays literal is the
 * command head, so a whole-line selection can't wrap the slash, the
 * whisper target, the NPC name or the container's style.
 */
describe("emote command bodies keep their marks", () => {
  test("a colored run in the argument reaches the wire", () => {
    const d = doc(line("text", t("/me waves at "), t("you", undefined, { color: "#e05252" })));
    assert.equal(serializeComposerDoc(d), '/me waves at <font color="#e05252">you</font>');
  });
  test("selecting the whole line leaves the command head outside the mark", () => {
    const d = doc(line("text", t("/me waves at you", ["bold"], { color: "#e05252" })));
    assert.equal(serializeComposerDoc(d), '/me <font color="#e05252">**waves at you**</font>');
  });
  test("aliases and casing match the dispatcher's", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/emote grins at "), t("Bob", ["italic"])))),
      "/emote grins at *Bob*",
    );
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/SHE nods to "), t("him", ["bold"])))),
      "/SHE nods to **him**",
    );
  });
  test("continuation lines are body too (block prefixes still suppressed)", () => {
    const d = doc(
      line("text", t("/me starts "), t("here", ["bold"])),
      line("quote", t("and "), t("ends", ["italic"])),
    );
    assert.equal(serializeComposerDoc(d), "/me starts **here**\nand *ends*");
  });
  test("a command that merely starts with an emote name keeps the identity rule", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/method calls "), t("x", ["bold"])))),
      "/method calls x",
    );
  });
  test("NBSP after the command word is not a separator (unknown command, stays literal)", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/me waves "), t("red", undefined, { color: "#e05252" })))),
      "/me waves red",
    );
  });
  test("marked emote bodies round-trip (history recall, draft restore)", () => {
    assertRoundTrip(doc(line("text", t("/me waves at "), t("you", undefined, { color: "#e05252" }))));
    assertRoundTrip(doc(line("text", t("/me "), t("grins", ["bold", "italic"]))));
  });
  test("plain emote text is still byte-exact", () => {
    for (const s of ["/me waves at everyone", "/me", "/me ", "/me 5*5 tokens :goblin:7:", "/me line one\nline two"]) {
      assert.equal(serializeComposerDoc(parseChatMarkdown(s)), s);
    }
  });
});

describe("whisper / reply bodies keep their marks (target stays literal)", () => {
  test("the body after the target carries marks", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/w Bob "), t("psst", undefined, { color: "#e05252" })))),
      '/w Bob <font color="#e05252">psst</font>',
    );
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/reply aBc123 "), t("sure", ["bold"])))),
      "/reply aBc123 **sure**",
    );
  });
  test("selecting the whole line leaves the target outside the mark", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/whisper Bob meet me", undefined, { color: "#e05252" })))),
      '/whisper Bob <font color="#e05252">meet me</font>',
    );
  });
  test("a NBSP target stays one literal token", () => {
    const NBSP = " ";
    assert.equal(
      serializeComposerDoc(
        doc(line("text", t(`/w The${NBSP}Watcher `), t("at the gate", ["italic"]))),
      ),
      `/w The${NBSP}Watcher *at the gate*`,
    );
  });
  test("an identity token target stays literal", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/w @cid:aBc-123 "), t("hi", ["bold"])))),
      "/w @cid:aBc-123 **hi**",
    );
  });
  test("a target with no body yet keeps the identity rule", () => {
    assert.equal(serializeComposerDoc(doc(line("text", t("/w Bob", ["bold"])))), "/w Bob");
  });
  test("round-trips", () => {
    assertRoundTrip(doc(line("text", t("/w Bob "), t("psst", undefined, { color: "#e05252" }))));
    assertRoundTrip(doc(line("text", t("/reply aBc123 "), t("sure", ["bold"]))));
    for (const s of ["/w _Shadow_ hi", "/whisper someone plain text", "/reply aBc123 plain"]) {
      assert.equal(serializeComposerDoc(parseChatMarkdown(s)), s);
    }
  });
});

describe("npc bodies keep their marks (name and inner /me stay literal)", () => {
  test("speech body carries marks", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/npc Innkeeper "), t("Welcome", undefined, { color: "#e05252" })))),
      '/npc Innkeeper <font color="#e05252">Welcome</font>',
    );
  });
  test("the inner /me of an NPC action belongs to the head", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/npc Innkeeper /me polishes a glass", undefined, { color: "#e05252" })))),
      '/npc Innkeeper /me <font color="#e05252">polishes a glass</font>',
    );
  });
  test("/npcmode is not /npc", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/npcmode "), t("on", ["bold"])))),
      "/npcmode on",
    );
  });
  test("round-trips", () => {
    assertRoundTrip(doc(line("text", t("/npc Innkeeper "), t("Welcome", undefined, { color: "#e05252" }))));
    for (const s of ["/npc Innkeeper Welcome, traveler.", "/npc Innkeeper /me polishes a glass."]) {
      assert.equal(serializeComposerDoc(parseChatMarkdown(s)), s);
    }
  });
});

describe("scene titles keep their marks (end keyword and image tail stay literal)", () => {
  test("the title carries marks", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/scene "), t("The market at dusk", undefined, { color: "#e05252" })))),
      '/scene <font color="#e05252">The market at dusk</font>',
    );
  });
  test("everything from the image pipe on stays literal", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/scene The market | https://example.com/a.jpg", ["bold"])))),
      "/scene **The market** | https://example.com/a.jpg",
    );
  });
  test("/scene end (and its aliases) keeps the identity rule", () => {
    for (const verb of ["end", "close", "stop", "END"]) {
      assert.equal(
        serializeComposerDoc(doc(line("text", t(`/scene ${verb}`, ["bold"])))),
        `/scene ${verb}`,
      );
    }
  });
  test("a second line is title text, not a marked body", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/scene Dusk")), line("text", t("second", ["bold"])))),
      "/scene Dusk\nsecond",
    );
  });
  test("round-trips", () => {
    assertRoundTrip(doc(line("text", t("/scene "), t("The market", undefined, { color: "#e05252" }))));
    for (const s of ["/scene The market at dusk", "/scene The market | https://example.com/a.jpg", "/scene end"]) {
      assert.equal(serializeComposerDoc(parseChatMarkdown(s)), s);
    }
  });
});

describe("container bodies keep their marks (style + accent stay literal)", () => {
  test("the body under the header carries marks", () => {
    assert.equal(
      serializeComposerDoc(doc(
        line("text", t("/container glass purple")),
        line("text", t("Notice: "), t("read this", undefined, { color: "#e05252" })),
      )),
      '/container glass purple\nNotice: <font color="#e05252">read this</font>',
    );
  });
  test("selecting everything leaves the header line literal", () => {
    assert.equal(
      serializeComposerDoc(doc(
        line("text", t("/container gradient purple", ["bold"])),
        line("text", t("body text", ["bold"])),
      )),
      "/container gradient purple\n**body text**",
    );
  });
  test("a same-line body carries marks, the style does not", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/container glass "), t("inline body", ["italic"])))),
      "/container glass *inline body*",
    );
  });
  test("an unrecognized style keeps the identity rule (usage error, not an embed)", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/container sparkly "), t("body", ["bold"])))),
      "/container sparkly body",
    );
  });
  test("aliases work and a non-color second word is body", () => {
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/embed solid "), t("body", ["bold"])))),
      "/embed solid **body**",
    );
    assert.equal(
      serializeComposerDoc(doc(line("text", t("/card glass Some "), t("text", ["bold"])))),
      "/card glass Some **text**",
    );
  });
  test("round-trips", () => {
    assertRoundTrip(doc(
      line("text", t("/container glass purple")),
      line("text", t("body", undefined, { color: "#e05252" })),
    ));
    for (const s of ["/container glass purple\nBody **here**", "/container glass\nline one\nline two"]) {
      assert.equal(serializeComposerDoc(parseChatMarkdown(s)), s);
    }
  });
});

describe("commands with no message body still flatten every mark", () => {
  const cases: Array<[string, string]> = [
    ["/color ", "#ff0000"],
    ["/go ", "the tavern"],
    ["/topic ", "Market day"],
    ["/roll ", "2d6"],
    ["/give ", "The Doctor 2 gold coin"],
    ["/duel ", "@cid:abc123XYZ"],
  ];
  for (const [head, rest] of cases) {
    test(`${head.trim()} keeps its args verbatim`, () => {
      assert.equal(
        serializeComposerDoc(doc(line("text", t(head), t(rest, ["bold"], { color: "#e05252" })))),
        head + rest,
      );
    });
  }
});

describe("HTML paste mapping", () => {
  test("Google Docs clipboard (font-weight spans inside a normal-weight <b> wrapper)", () => {
    const html =
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234">' +
      '<p dir="ltr" style="line-height:1.38;margin-top:0pt;">' +
      '<span style="font-size:11pt;font-family:Arial;color:#000000;font-weight:700;font-style:normal;">Bold lead </span>' +
      '<span style="font-size:11pt;font-family:Arial;color:#000000;font-weight:400;font-style:italic;">then italic</span>' +
      "</p>" +
      '<p dir="ltr"><span style="font-weight:400;">plain tail</span></p>' +
      "</b>";
    const d = htmlClipboardToComposerDoc(html);
    assert.equal(serializeComposerDoc(d), "**Bold lead** *then italic*\nplain tail");
  });

  test("Word clipboard (mso list paragraphs, o:p noise, conditional comments)", () => {
    const html =
      "<html><head><style>p.MsoNormal{margin:0}</style></head><body>" +
      '<p class="MsoNormal">Hello <b>world</b><o:p></o:p></p>' +
      "<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><![if !supportLists]>" +
      "<span style='mso-list:Ignore'>·<span style='font:7.0pt \"Times New Roman\"'>&nbsp;&nbsp;</span></span>" +
      "<![endif]>Item one<o:p></o:p></p>" +
      "<p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><![if !supportLists]>" +
      "<span style='mso-list:Ignore'>·<span style='font:7.0pt \"Times New Roman\"'>&nbsp;&nbsp;</span></span>" +
      "<![endif]>Item <i>two</i></p>" +
      "</body></html>";
    const d = htmlClipboardToComposerDoc(html);
    assert.equal(serializeComposerDoc(d), "Hello **world**\n- Item one\n- Item *two*");
  });

  test("browser copy (semantic tags, links, lists, blockquote)", () => {
    const html =
      "Intro <b>bold</b> and <a href=\"https://example.com/x\">a link</a>" +
      "<ul><li>one</li><li><em>two</em></li></ul>" +
      "<blockquote><p>wise words</p></blockquote>";
    const d = htmlClipboardToComposerDoc(html);
    assert.equal(
      serializeComposerDoc(d),
      "Intro **bold** and [a link](https://example.com/x)\n- one\n- *two*\n> wise words",
    );
  });

  test("unsupported structure drops to plain text, never raw HTML", () => {
    const html =
      "<table><tr><td>cell A</td><td>cell B</td></tr></table>" +
      '<img src="https://x.com/y.png" alt="pic"><script>alert(1)</script>' +
      "<h1>Heading</h1>";
    const d = htmlClipboardToComposerDoc(html);
    const wire = serializeComposerDoc(d);
    assert.ok(!wire.includes("<"), wire);
    assert.ok(wire.includes("cell A"));
    assert.ok(!wire.includes("alert"), wire);
    assert.ok(wire.includes("Heading"));
  });

  test("javascript: links are not linkified", () => {
    const d = htmlClipboardToComposerDoc('<a href="javascript:alert(1)">click</a>');
    assert.equal(serializeComposerDoc(d), "click");
  });

  test("colors and font sizes carry through as font marks", () => {
    const d = htmlClipboardToComposerDoc('<span style="color:#ff0000;font-size:30px">red</span>');
    assert.equal(serializeComposerDoc(d), '<font color="#ff0000" size="4">red</font>');
  });

  test("underline and strike via CSS map to marks", () => {
    const d = htmlClipboardToComposerDoc(
      '<span style="text-decoration:underline">u</span> <span style="text-decoration:line-through">s</span>',
    );
    assert.equal(serializeComposerDoc(d), "<u>u</u> ~~s~~");
  });
});
