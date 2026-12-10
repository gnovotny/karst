/**
 * Generation grammar adapted from the pinned upstream apply_patch.lark.
 * See third-party/codex/NOTICE.md and LICENSE for provenance.
 * Additions: the existing mode extension and empty Add File bodies.
 * The host parser still owns validation, bounds and atomic application.
 */
export const PATCH_INPUT_LARK = `start: begin_patch mode? hunk+ end_patch
begin_patch: "*** Begin Patch" LF
end_patch: "*** End Patch" LF?
mode: "*** Mode: " ("ordered" | "original") LF

hunk: add_hunk | delete_hunk | update_hunk
add_hunk: "*** Add File: " filename LF add_line*
delete_hunk: "*** Delete File: " filename LF
update_hunk: "*** Update File: " filename LF change_move? change?

filename: /(.+)/
add_line: "+" /(.*)/ LF -> line

change_move: "*** Move to: " filename LF
change: (change_context | change_line)+ eof_line?
change_context: ("@@" | "@@ " /(.+)/) LF
change_line: ("+" | "-" | " ") /(.*)/ LF
eof_line: "*** End of File" LF

%import common.LF
`;
