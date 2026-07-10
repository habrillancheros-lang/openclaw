import Testing

struct ShareDraftSanitizerTests {
    @Test func `removes standalone share scaffolding case insensitively`() {
        #expect(ShareDraftSanitizer.sanitize(nil) == nil)
        #expect(ShareDraftSanitizer.sanitize("   \n") == nil)
        #expect(ShareDraftSanitizer.sanitize("tExT:") == nil)
        #expect(ShareDraftSanitizer.sanitize("Shared from iOS.") == nil)
        #expect(ShareDraftSanitizer.sanitize("Shared attachment(s):") == nil)
        #expect(ShareDraftSanitizer.sanitize("Please help me with this.") == nil)
    }

    @Test func `preserves legitimate text that starts like scaffolding`() {
        #expect(ShareDraftSanitizer.sanitize("Text: the quick brown fox") == "Text: the quick brown fox")
        #expect(ShareDraftSanitizer.sanitize("TEXT: legitimate") == "TEXT: legitimate")
        #expect(ShareDraftSanitizer.sanitize("Please help me with this. It is urgent") ==
            "Please help me with this. It is urgent")
    }

    @Test func `removes only exact scaffold lines from multiline content`() {
        let raw = "  Text: ok  \n\nShared from iOS.\n  second line  "
        #expect(ShareDraftSanitizer.sanitize(raw) == "Text: ok\nsecond line")
    }
}
