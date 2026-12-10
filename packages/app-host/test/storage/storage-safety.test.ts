/**
 * storage-safety — renamed PE/ELF/Mach-O/Java-class/shebang, HTML-prefix
 * polyglots, grant-type mismatch, sniffed-truth-stored assertions.
 * Fixtures: test/fixtures/magic-bytes.ts · grant-tokens
 */
import { describe, expect, it } from "vitest";
import { buildClaims } from "./fixtures/grant-tokens.js";
import {
  BENIGN_MAGIC,
  DANGEROUS_MAGIC,
  MAGIC_BYTE_CORPUS,
  POLYGLOT_MAGIC,
  RENAMED_MAGIC,
} from "./fixtures/magic-bytes.js";
import { checkUpload, SafetyError, sniff } from "../../src/storage/safety.js";

const IMAGE_GRANT = buildClaims({
  allowedTypes: ["image/png", "image/jpeg", "image/svg+xml", "image/*"],
  maxBytes: 1_048_576,
});

const WIDE_GRANT = buildClaims({
  allowedTypes: [
    "image/png",
    "image/jpeg",
    "image/svg+xml",
    "image/*",
    "application/pdf",
    "text/plain",
    "text/html",
  ],
  maxBytes: 1_048_576,
});

describe("storage-safety", () => {
  describe("magic-byte refuse — executables", () => {
    it("corpus: every DANGEROUS_MAGIC case sniffs dangerous with expected type", () => {
      for (const c of DANGEROUS_MAGIC) {
        const s = sniff(c.bytes);
        expect(s.dangerous, c.name).toBe(true);
        expect(s.sniffedContentType, c.name).toBe(c.sniffedContentType);
      }
    });
  });

  describe("renamed executables (benign declaration, dangerous bytes)", () => {
    it("refuses PE bytes declared as image/png (.png extension)", () => {
      const c = RENAMED_MAGIC.find((x) => x.name === "renamed-pe-as-png")!;
      const s = sniff(c.bytes);
      expect(s.sniffedContentType).toBe("application/x-msdownload");
      expect(s.dangerous).toBe(true);
      expect(() =>
        checkUpload({
          declaredType: c.declaredContentType!,
          filename: `evil${c.declaredExtension}`,
          bytes: c.bytes,
          grant: IMAGE_GRANT,
        }),
      ).toThrow(SafetyError);
    });

    it("refuses ELF bytes declared as image/jpeg (.jpg extension)", () => {
      const c = RENAMED_MAGIC.find((x) => x.name === "renamed-elf-as-jpeg")!;
      expect(sniff(c.bytes).dangerous).toBe(true);
      expect(() =>
        checkUpload({
          declaredType: c.declaredContentType!,
          filename: `evil${c.declaredExtension}`,
          bytes: c.bytes,
          grant: IMAGE_GRANT,
        }),
      ).toThrow(SafetyError);
    });

    it("refuses Mach-O bytes declared as application/pdf (.pdf extension)", () => {
      const c = RENAMED_MAGIC.find((x) => x.name === "renamed-macho-as-pdf")!;
      expect(sniff(c.bytes).dangerous).toBe(true);
      expect(() =>
        checkUpload({
          declaredType: c.declaredContentType!,
          filename: `evil${c.declaredExtension}`,
          bytes: c.bytes,
          grant: WIDE_GRANT,
        }),
      ).toThrow(SafetyError);
    });

    it("refuses CAFEBABE bytes declared as image/gif (.gif extension)", () => {
      const c = RENAMED_MAGIC.find((x) => x.name === "renamed-cafebabe-as-gif")!;
      expect(sniff(c.bytes).dangerous).toBe(true);
      expect(() =>
        checkUpload({
          declaredType: c.declaredContentType!,
          filename: `evil${c.declaredExtension}`,
          bytes: c.bytes,
          grant: {
            allowedTypes: ["image/gif", "image/*"],
            maxBytes: 1_048_576,
          },
        }),
      ).toThrow(SafetyError);
    });

    it("refuses shebang bytes declared as text/plain (.txt extension)", () => {
      const c = RENAMED_MAGIC.find((x) => x.name === "renamed-shebang-as-txt")!;
      expect(sniff(c.bytes).dangerous).toBe(true);
      expect(() =>
        checkUpload({
          declaredType: c.declaredContentType!,
          filename: `evil${c.declaredExtension}`,
          bytes: c.bytes,
          grant: WIDE_GRANT,
        }),
      ).toThrow(SafetyError);
    });
  });

  describe("HTML-prefix polyglots", () => {
    it("refuses leading <!doctype html> prefix ahead of PNG bytes", () => {
      const c = POLYGLOT_MAGIC.find((x) => x.name === "polyglot-html-prefix-png")!;
      const s = sniff(c.bytes);
      expect(s).toMatchObject({
        sniffedContentType: "text/html",
        dangerous: true,
      });
      try {
        checkUpload({
          declaredType: "image/png",
          bytes: c.bytes,
          grant: IMAGE_GRANT,
        });
        expect.fail("expected throw");
      } catch (e) {
        expect(e).toBeInstanceOf(SafetyError);
        expect((e as SafetyError).reason).toBe("html-polyglot");
      }
    });

    it("refuses leading <svg polyglot wrapping PE bytes", () => {
      const c = POLYGLOT_MAGIC.find((x) => x.name === "polyglot-svg-prefix-pe")!;
      const s = sniff(c.bytes);
      expect(s).toMatchObject({
        sniffedContentType: "image/svg+xml",
        dangerous: true,
      });
      expect(() =>
        checkUpload({
          declaredType: "image/svg+xml",
          bytes: c.bytes,
          grant: IMAGE_GRANT,
        }),
      ).toThrow(SafetyError);
    });

    it("HTML-prefix reject fires even when grant allows text/html", () => {
      const c = POLYGLOT_MAGIC.find((x) => x.name === "polyglot-html-prefix-png")!;
      expect(() =>
        checkUpload({
          declaredType: "text/html",
          bytes: c.bytes,
          grant: WIDE_GRANT,
        }),
      ).toThrow(SafetyError);
    });
  });

  describe("benign controls (must still sniff correctly)", () => {
    it("accepts PNG magic and stores contentType image/png", () => {
      const c = BENIGN_MAGIC.find((x) => x.name === "png")!;
      const s = sniff(c.bytes);
      expect(s).toMatchObject({
        sniffedContentType: "image/png",
        dangerous: false,
      });
      const out = checkUpload({
        declaredType: "image/png",
        bytes: c.bytes,
        grant: IMAGE_GRANT,
      });
      expect(out.contentType).toBe("image/png");
    });

    it("accepts JPEG magic and stores contentType image/jpeg", () => {
      const c = BENIGN_MAGIC.find((x) => x.name === "jpeg")!;
      const out = checkUpload({
        declaredType: "image/jpeg",
        bytes: c.bytes,
        grant: IMAGE_GRANT,
      });
      expect(out.contentType).toBe("image/jpeg");
    });

    it("accepts PDF magic and stores contentType application/pdf", () => {
      const c = BENIGN_MAGIC.find((x) => x.name === "pdf")!;
      const out = checkUpload({
        declaredType: "application/pdf",
        bytes: c.bytes,
        grant: WIDE_GRANT,
      });
      expect(out.contentType).toBe("application/pdf");
    });

    it("accepts plain UTF-8 text and stores contentType text/plain", () => {
      const c = BENIGN_MAGIC.find((x) => x.name === "utf8-text")!;
      const out = checkUpload({
        declaredType: "text/plain",
        bytes: c.bytes,
        grant: WIDE_GRANT,
      });
      expect(out.contentType).toBe("text/plain");
    });

    it("accepts SVG under an image/* grant but marks sniffed contentType image/svg+xml", () => {
      const c = BENIGN_MAGIC.find((x) => x.name === "svg-scriptable")!;
      const s = sniff(c.bytes);
      expect(s).toMatchObject({
        sniffedContentType: "image/svg+xml",
        dangerous: false,
      });
      const out = checkUpload({
        declaredType: "image/svg+xml",
        bytes: c.bytes,
        grant: IMAGE_GRANT,
      });
      expect(out.contentType).toBe("image/svg+xml");
    });
  });

  describe("F07 admitted file types", () => {
    it.each([
      ["GIF87a", "image/gif"],
      ["GIF89a", "image/gif"],
      ["RIFF\u0004\u0000\u0000\u0000WEBP", "image/webp"],
      ['<svg xmlns="http://www.w3.org/2000/svg"/>', "image/svg+xml"],
      ['name,note\r\nAlice,"hello, world"\r\n', "text/csv"],
    ])("admits %s as %s", (source, contentType) => {
      const bytes = new TextEncoder().encode(source);
      expect(sniff(bytes)).toEqual({ sniffedContentType: contentType, dangerous: false });
      expect(
        checkUpload({
          bytes,
          declaredType: contentType,
          grant: { allowedTypes: [contentType], maxBytes: 4096 },
        }).contentType,
      ).toBe(contentType);
    });

    // Independent fixtures generated with Python zipfile: deflated XML parts.
    it.each([
      [
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "UEsDBBQAAAAIAHKjRF05zmwcCQAAAAcAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLMpSCwq0bcDAFBLAwQUAAAACAByo0RdOc5sHAkAAAAHAAAAEQAAAHdvcmQvZG9jdW1lbnQueG1ssylILCrRtwMAUEsBAhQDFAAAAAgAcqNEXTnObBwJAAAABwAAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAMUAAAACAByo0RdOc5sHAkAAAAHAAAAEQAAAAAAAAAAAAAAgAE6AAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAIAAgCAAAAAcgAAAAAA",
      ],
      [
        "xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "UEsDBBQAAAAIAHKjRF05zmwcCQAAAAcAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLMpSCwq0bcDAFBLAwQUAAAACAByo0RdOc5sHAkAAAAHAAAADwAAAHhsL3dvcmtib29rLnhtbLMpSCwq0bcDAFBLAQIUAxQAAAAIAHKjRF05zmwcCQAAAAcAAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAcqNEXTnObBwJAAAABwAAAA8AAAAAAAAAAAAAAIABOgAAAHhsL3dvcmtib29rLnhtbFBLBQYAAAAAAgACAH4AAABwAAAAAAA=",
      ],
      [
        "pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "UEsDBBQAAAAIAHKjRF05zmwcCQAAAAcAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLMpSCwq0bcDAFBLAwQUAAAACAByo0RdOc5sHAkAAAAHAAAAFAAAAHBwdC9wcmVzZW50YXRpb24ueG1ssylILCrRtwMAUEsBAhQDFAAAAAgAcqNEXTnObBwJAAAABwAAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAMUAAAACAByo0RdOc5sHAkAAAAHAAAAFAAAAAAAAAAAAAAAgAE6AAAAcHB0L3ByZXNlbnRhdGlvbi54bWxQSwUGAAAAAAIAAgCDAAAAdQAAAAAA",
      ],
    ] as const)(
      "recognizes %s by archive entries without a filename",
      (_extension, contentType, base64) => {
        const bytes = Buffer.from(base64, "base64");
        expect(sniff(bytes.subarray(0, bytes.length - 1)).dangerous).toBe(true);
        expect(sniff(bytes)).toEqual({ sniffedContentType: contentType, dangerous: false });
        expect(
          checkUpload({
            bytes,
            declaredType: contentType,
            grant: { allowedTypes: [contentType], maxBytes: 4096 },
          }).contentType,
        ).toBe(contentType);
      },
    );

    it.each([
      ["bare ZIP signature", "UEsDBA=="],
      [
        "renamed ZIP with unrelated entries",
        "UEsDBBQAAAAIAHKjRF05zmwcCQAAAAcAAAAKAAAAcmVhZG1lLnR4dLMpSCwq0bcDAFBLAQIUAxQAAAAIAHKjRF05zmwcCQAAAAcAAAAKAAAAAAAAAAAAAACAAQAAAAByZWFkbWUudHh0UEsFBgAAAAABAAEAOAAAADEAAAAAAA==",
      ],
      [
        "Office part without content types",
        "UEsDBBQAAAAIAHKjRF05zmwcCQAAAAcAAAARAAAAd29yZC9kb2N1bWVudC54bWyzKUgsKtG3AwBQSwECFAMUAAAACAByo0RdOc5sHAkAAAAHAAAAEQAAAAAAAAAAAAAAgAEAAAAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAEAAQA/AAAAOAAAAAAA",
      ],
      [
        "content types without Office parts",
        "UEsDBBQAAAAIAHKjRF05zmwcCQAAAAcAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLMpSCwq0bcDAFBLAQIUAxQAAAAIAHKjRF05zmwcCQAAAAcAAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsFBgAAAAABAAEAQQAAADoAAAAAAA==",
      ],
    ] as const)("refuses %s even when declared and named docx", (_label, base64) => {
      const bytes = Buffer.from(base64, "base64");
      expect(sniff(bytes).dangerous).toBe(true);
      expect(() =>
        checkUpload({
          bytes,
          filename: "renamed.docx",
          declaredType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          grant: { allowedTypes: [".docx"], maxBytes: 4096 },
        }),
      ).toThrow(SafetyError);
    });

    it.each([
      'name,note\nAlice,"two\nlines"\n',
      'name,note\nAlice,"a ""quoted"" word"\n',
      "\ufeffname,note\r\nAlice,hello\r\n",
    ])("recognizes quoted and UTF-8 CSV records", (source) => {
      expect(sniff(new TextEncoder().encode(source)).sniffedContentType).toBe("text/csv");
    });

    it.each(["hello world\n", "a,b\nc,d,e\n", 'a,"unclosed\n'])(
      "keeps non-CSV text as plain text",
      (source) => {
        expect(sniff(new TextEncoder().encode(source)).sniffedContentType).toBe("text/plain");
      },
    );
  });

  describe("grant-type mismatch (HTML accept semantics)", () => {
    it("refuses when sniffed type is outside the grant's allowedTypes (image grant + PDF bytes)", () => {
      const pdf = BENIGN_MAGIC.find((x) => x.name === "pdf")!;
      // declared as image/png (in grant) but bytes sniff as PDF (not in image grant)
      // declared gate first: image/png is allowed — then sniffed PDF fails
      expect(() =>
        checkUpload({
          declaredType: "image/png",
          bytes: pdf.bytes,
          grant: buildClaims({
            allowedTypes: ["image/png", "image/jpeg"],
            maxBytes: 1_048_576,
          }),
        }),
      ).toThrow(SafetyError);
      try {
        checkUpload({
          declaredType: "image/png",
          bytes: pdf.bytes,
          grant: buildClaims({
            allowedTypes: ["image/png", "image/jpeg"],
            maxBytes: 1_048_576,
          }),
        });
      } catch (e) {
        expect((e as SafetyError).reason).toBe("grant-type-mismatch");
      }
    });

    it("refuses when declared type is outside allowedTypes even if bytes would sniff allowed", () => {
      const png = BENIGN_MAGIC.find((x) => x.name === "png")!;
      expect(() =>
        checkUpload({
          declaredType: "application/pdf",
          bytes: png.bytes,
          grant: buildClaims({
            allowedTypes: ["image/png"],
            maxBytes: 1_048_576,
          }),
        }),
      ).toThrow(SafetyError);
    });

    it("allowedTypes uses HTML accept semantics (exact type/subtype, type/*, .ext) — image/* admits image/png and image/jpeg, rejects application/pdf and text/html", () => {
      const grant = buildClaims({
        allowedTypes: ["image/*"],
        maxBytes: 1_048_576,
      });
      const png = BENIGN_MAGIC.find((x) => x.name === "png")!;
      const jpeg = BENIGN_MAGIC.find((x) => x.name === "jpeg")!;
      const pdf = BENIGN_MAGIC.find((x) => x.name === "pdf")!;

      expect(
        checkUpload({
          declaredType: "image/png",
          bytes: png.bytes,
          grant,
        }).contentType,
      ).toBe("image/png");
      expect(
        checkUpload({
          declaredType: "image/jpeg",
          bytes: jpeg.bytes,
          grant,
        }).contentType,
      ).toBe("image/jpeg");
      expect(() =>
        checkUpload({
          declaredType: "application/pdf",
          bytes: pdf.bytes,
          grant,
        }),
      ).toThrow(SafetyError);
      expect(() =>
        checkUpload({
          declaredType: "text/html",
          bytes: png.bytes,
          grant,
        }),
      ).toThrow(SafetyError);
    });
  });

  describe("sniffed-truth stored", () => {
    it("client declaring image/jpeg for PNG bytes stores image/png (if both allowed) or refuses", () => {
      const png = BENIGN_MAGIC.find((x) => x.name === "png")!;
      // both allowed → store png
      expect(
        checkUpload({
          declaredType: "image/jpeg",
          bytes: png.bytes,
          grant: IMAGE_GRANT,
        }).contentType,
      ).toBe("image/png");
      // only jpeg allowed → sniffed png fails grant
      expect(() =>
        checkUpload({
          declaredType: "image/jpeg",
          bytes: png.bytes,
          grant: buildClaims({
            allowedTypes: ["image/jpeg"],
            maxBytes: 1_048_576,
          }),
        }),
      ).toThrow(SafetyError);
    });
  });

  describe("dual check order", () => {
    it("dangerous magic refuse runs even when the grant's allowedTypes would admit the declaration", () => {
      const pe = MAGIC_BYTE_CORPUS.find((x) => x.name === "pe-mz")!;
      // Grant admits the declared type AND the PE sniffed type
      expect(() =>
        checkUpload({
          declaredType: "application/x-msdownload",
          bytes: pe.bytes,
          grant: {
            allowedTypes: ["application/x-msdownload", "image/png"],
            maxBytes: 1_048_576,
          },
        }),
      ).toThrow(SafetyError);
      try {
        checkUpload({
          declaredType: "application/x-msdownload",
          bytes: pe.bytes,
          grant: {
            allowedTypes: ["application/x-msdownload", "image/png"],
            maxBytes: 1_048_576,
          },
        });
      } catch (e) {
        expect((e as SafetyError).reason).toBe("dangerous-magic");
      }
    });
  });

  describe("real UTF-8 validation (binary must not become text/plain)", () => {
    it("valid UTF-8 → text/plain, not dangerous", () => {
      const bytes = new TextEncoder().encode("hello karst — café\n");
      const s = sniff(bytes);
      expect(s.sniffedContentType).toBe("text/plain");
      expect(s.dangerous).toBe(false);
    });

    it("invalid UTF-8 / random binary → not text/plain, dangerous", () => {
      // Lone continuation bytes / overlong — invalid UTF-8 sequences
      const invalid = new Uint8Array([0x80, 0x81, 0xff, 0xfe, 0x41, 0x42]);
      const s = sniff(invalid);
      expect(s.sniffedContentType).not.toBe("text/plain");
      expect(s.sniffedContentType).toBe("application/octet-stream");
      expect(s.dangerous).toBe(true);
      expect(() =>
        checkUpload({
          declaredType: "application/octet-stream",
          bytes: invalid,
          grant: {
            allowedTypes: ["application/octet-stream", "text/plain"],
            maxBytes: 1_048_576,
          },
        }),
      ).toThrow(SafetyError);
    });
  });

  describe("markup detection tolerates BOM / whitespace / XML-decl", () => {
    const pureSvg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>',
    );

    it("SVG with leading UTF-8 BOM still sniffs image/svg+xml", () => {
      const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...pureSvg]);
      const s = sniff(bom);
      expect(s.sniffedContentType).toBe("image/svg+xml");
      expect(s.dangerous).toBe(false);
    });

    it("SVG with leading whitespace still sniffs image/svg+xml", () => {
      const ws = new TextEncoder().encode('\n\t  <svg xmlns="http://www.w3.org/2000/svg"/>');
      const s = sniff(ws);
      expect(s.sniffedContentType).toBe("image/svg+xml");
    });

    it("SVG with XML declaration still sniffs image/svg+xml", () => {
      const withXml = new TextEncoder().encode(
        '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
      );
      const s = sniff(withXml);
      expect(s.sniffedContentType).toBe("image/svg+xml");
      expect(s.dangerous).toBe(false);
    });

    it("HTML with BOM still sniffs text/html dangerous", () => {
      const html = new TextEncoder().encode("<!doctype html><html></html>");
      const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...html]);
      expect(sniff(bom)).toMatchObject({
        sniffedContentType: "text/html",
        dangerous: true,
      });
    });

    it("I3 fix wave 2: SVG with >512-byte whitespace XML decl is NOT text/plain and refuses", () => {
      // Crafted <?xml …?> whose closing ?> sits past the 512-byte scan window.
      // Old path: no ?> found → fall through to text/plain → lose the SVG classification.
      const pad = " ".repeat(520);
      const crafted = new TextEncoder().encode(
        `<?xml version="1.0"${pad}?><svg xmlns="http://www.w3.org/2000/svg"/>`,
      );
      const s = sniff(crafted);
      expect(s.sniffedContentType).not.toBe("text/plain");
      expect(s.dangerous).toBe(true);
    });

    it("I3 fix wave 2: unclosed <?xml prolog (no ?> at all) never degrades to text/plain", () => {
      const unclosed = new TextEncoder().encode(
        '<?xml version="1.0" encoding="UTF-8" ' + " ".repeat(600),
      );
      const s = sniff(unclosed);
      expect(s.sniffedContentType).not.toBe("text/plain");
      expect(s.dangerous).toBe(true);
    });
  });

  describe("Minor — unknown-type is reachable", () => {
    it("empty bytes → unknown-type via checkUpload", () => {
      try {
        checkUpload({
          declaredType: "application/octet-stream",
          bytes: new Uint8Array(0),
          grant: {
            allowedTypes: ["application/octet-stream"],
            maxBytes: 1_048_576,
          },
        });
        expect.fail("expected throw");
      } catch (e) {
        expect(e).toBeInstanceOf(SafetyError);
        expect((e as SafetyError).reason).toBe("unknown-type");
      }
    });
  });
});
