"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { coordinateToSquare, squareToCoordinate, type Coordinate, type VariantDefinition } from "@rookery/rules";
import { firstFlightVariant } from "@rookery/rules/fixtures";
import { BoardSurface } from "@/components/board-surface";
import { variantBoardPieces } from "@/features/variant-board/board-adapter";
import rookeryLogo from "../../app/icon.png";
import { ObjectiveEditor } from "@/features/objective-editor/objective-editor";
import { ShowcasePicker } from "@/features/objective-editor/showcase-picker";
import { objectiveChoices, targetResizeError, toggleTarget } from "@/features/objective-editor/model";
import { PieceLibrary } from "@/features/piece-library/piece-library";
import { TypeDesigner } from "@/features/piece-library/type-designer";
import { EditorModal } from "@/features/piece-library/modal";
import { removeType } from "@/features/piece-library/model";
import { SessionPieceArt, usePieceAppearance } from "@/features/piece-library/appearance";
import { draftIssues, movePiece, placePiece, playtestDraft, removePiece, replacePiece, resizeBoard, resizeImpact, sameCell, setCellDisabled, type EditResult } from "./model";
import styles from "./variant-editor.module.css";

export type VariantEditorProps = {
  initialVariant?: VariantDefinition;
  onPlaytest?: (variant: VariantDefinition) => string | void;
  /** Receives every committed draft, including the initial one, so a container can persist it. */
  onDraftChange?: (variant: VariantDefinition) => void;
  /** Replaces the default status message on mount, e.g. after recovery or reset. */
  initialMessage?: string;
  /** Container-owned controls rendered below the introduction with the current draft, such as save status and export. */
  draftControls?: (draft: VariantDefinition) => ReactNode;
  draftLabel?: string;
  onLeave?: () => boolean;
};

export function VariantEditor({ initialVariant = firstFlightVariant, onPlaytest, onDraftChange, initialMessage, draftControls, draftLabel = "Local draft", onLeave }: VariantEditorProps) {
  const [draft, setDraft] = useState<VariantDefinition>(initialVariant);
  const [selected, setSelected] = useState<Coordinate | null>(null);
  const [tool, setTool] = useState("select");
  const [owner, setOwner] = useState(initialVariant.players[0]?.id ?? "");
  const [paletteType, setPaletteType] = useState(initialVariant.pieceTypes[0]?.id ?? "");
  const [typeId, setTypeId] = useState(initialVariant.pieceTypes[0]?.id ?? "");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [removingType, setRemovingType] = useState<string | null>(null);
  const { tokens, setToken } = usePieceAppearance();
  const [files, setFiles] = useState(String(initialVariant.board.files));
  const [ranks, setRanks] = useState(String(initialVariant.board.ranks));
  const [pendingResize, setPendingResize] = useState<{ files: number; ranks: number } | null>(null);
  const [cell, setCell] = useState("a1");
  const [targetPlayer,setTargetPlayer]=useState<string|null>(null);
  const [editorRevision,setEditorRevision]=useState(0);
  const [message, setMessage] = useState(initialMessage ?? (onDraftChange
    ? `${initialVariant.name} is ready to customize. Valid changes save automatically in this browser.`
    : "First Flight is ready to customize. Changes stay in this tab; download a valid draft to keep it."));
  const issues = useMemo(() => draftIssues(draft), [draft]);
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);
  const blocking = issues.filter(i => i.severity === "error");
  const type = draft.pieceTypes.find(t => t.id === typeId);
  const selectedPiece = draft.setup.find(p => selected && sameCell(p.at, selected));

  function commit(result: EditResult, text: string) {
    if (!result.ok) { setMessage(result.message); return false; }
    setDraft(result.value); setMessage(text); return true;
  }

  function activate(at: Coordinate) {
    if(targetPlayer){const result=toggleTarget(draft,targetPlayer,at);if(commit(result,`${draft.players.find(p=>p.id===targetPlayer)?.name} targets updated.`))setSelected(at);return;}
    const piece = draft.setup.find(p => sameCell(p.at, at));
    if (tool === "place") { commit(placePiece(draft, at, paletteType, owner), `Placed a piece on ${coordinateToSquare(at)}.`); return; }
    if (tool === "replace") { commit(replacePiece(draft, at, paletteType, owner), `Replaced the piece on ${coordinateToSquare(at)}, preserving its ID.`); return; }
    if (tool === "remove") { if (commit(removePiece(draft, at), "Piece removed.")) setSelected(null); return; }
    if (selectedPiece && !piece) {
      if (commit(movePiece(draft, selectedPiece.id, at), `Moved piece to ${coordinateToSquare(at)}.`)) setSelected(at);
    } else {
      setSelected(piece ? at : null);
      setMessage(piece ? `Selected ${piece.id}. Activate an empty cell to move it.` : "Select an existing piece to move it.");
    }
  }

  function requestResize() {
    const f = Number(files), r = Number(ranks);
    if([f,r].every(n=>Number.isInteger(n)&&n>=1&&n<=26)){const targetError=targetResizeError(draft,f,r);if(targetError){setMessage(targetError);return;}}
    const result = resizeBoard(draft, f, r);
    if (!result.ok && Number.isInteger(f) && Number.isInteger(r) && f >= 1 && f <= 26 && r >= 1 && r <= 26) {
      setPendingResize({ files: f, ranks: r }); return;
    }
    if (commit(result, "Board resized.")) { setSelected(null); setPendingResize(null); }
  }

  function handoff() {
    if (blocking.length) { setMessage("Resolve blocking issues before playtest."); return; }
    const valid = playtestDraft(draft);
    if (!valid) { setMessage("Resolve blocking issues before handing off this draft."); return; }
    if (onPlaytest) {
      const integrationError = onPlaytest(valid);
      if (integrationError) setMessage(integrationError);
      return;
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(valid, null, 2)], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = `${valid.id}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage("Downloaded the validated variant. Playtest integration will use this same draft.");
  }

  const impact = pendingResize ? resizeImpact(draft, pendingResize.files, pendingResize.ranks) : null;
  return <main className={styles.editor} onKeyDown={e => { if (e.key === "Escape") { setSelected(null); setMessage("Selection cleared."); } }}>
    <a href="#editor-board" className="skip-link">Skip to board</a>
    <header className={styles.header}>
      <Link href="/" onNavigate={event => { if (onLeave && !onLeave()) event.preventDefault(); }} className={styles.brand} aria-label="Rookery home">
        <Image src={rookeryLogo} alt="" width={42} height={42} priority />
      </Link>
      <span className={styles.badge}>{draftLabel}</span>
      <a href="#objective-panel">Objective settings ↓</a>
      <button className={styles.primary} disabled={blocking.length > 0} onClick={handoff}>{onPlaytest ? "Open playtest" : "Download valid draft"} <span aria-hidden="true">↗</span></button>
    </header>
    <div className={styles.intro}><div><p className={styles.eyebrow}>Variant workshop · 01</p><h1>Make your next move.</h1><p>Shape the board. Give your pieces a new way to play.</p></div><div className={styles.draftName}><strong>{draft.name}</strong><span>{objectiveChoices.find(o=>o.type===draft.objectives[0]?.type)?.name} · {draft.players.length} players</span></div></div>
    {draftControls?.(draft)}
    <ShowcasePicker draft={draft} onLoad={next=>{setDraft(next);setSelected(null);setTargetPlayer(null);setTool("select");setOwner(next.players[0]?.id??"");setPaletteType(next.pieceTypes[0]?.id??"");setTypeId(next.pieceTypes[0]?.id??"");setEditorRevision(revision=>revision+1);setLibraryOpen(false);setRemovingType(null);Object.keys(tokens).forEach(id=>setToken(id,""));setFiles(String(next.board.files));setRanks(String(next.board.ranks));setPendingResize(null);setCell("a1");setMessage(`${next.name} loaded. Customize its board, pieces and objective.`);}} />
    <div className={styles.workspace}>
      <section className={styles.panel} aria-labelledby="setup-heading">
        <p className={styles.eyebrow}>01 · The canvas</p><h2 id="setup-heading">Board & pieces</h2>
        <form onSubmit={e => { e.preventDefault(); requestResize(); }}>
          <div className={styles.fieldRow}>
            <label>Files (columns)<input type="number" min="1" max="26" step="1" required value={files} onChange={e => { setFiles(e.target.value); setPendingResize(null); }} /></label>
            <label>Ranks (rows)<input type="number" min="1" max="26" step="1" required value={ranks} onChange={e => { setRanks(e.target.value); setPendingResize(null); }} /></label>
          </div><button type="submit">Apply board size</button>
        </form>
        {pendingResize && impact && <div className={styles.warning} role="alert" aria-label="Destructive resize confirmation">
          <strong>Resize to {pendingResize.files} × {pendingResize.ranks}?</strong>
          <p>This removes {impact.pieces.length} piece(s) and {impact.disabledCells.length} disabled cell(s).</p>
          {impact.pieces.length > 0 && <ul>{impact.pieces.map(p => <li key={p.id}>{p.id} at {coordinateToSquare(p.at)}</li>)}</ul>}
          {impact.disabledCells.length > 0 && <p>Disabled cells: {impact.disabledCells.map(coordinateToSquare).join(", ")}</p>}
          <button onClick={() => { if (commit(resizeBoard(draft, pendingResize.files, pendingResize.ranks, true), "Resize confirmed; listed items removed.")) { setPendingResize(null); setSelected(null); } }}>Confirm resize and remove</button>
          <button onClick={() => setPendingResize(null)}>Cancel resize</button>
        </div>}
        <hr />
        <fieldset className={styles.tools}><legend>Board tool</legend>{[["select", "Select / move"], ["place", "Place"], ["replace", "Replace"], ["remove", "Remove"]].map(([value, label]) => <label key={value}>
          <input type="radio" name="tool" value={value} checked={tool === value} onChange={() => { setTool(value); setSelected(null);setTargetPlayer(null); }} />{label}
        </label>)}</fieldset>
        <button className={styles.primary} onClick={() => setLibraryOpen(true)}>+ Add piece type</button>
        <label>Palette player<select value={owner} onChange={e => setOwner(e.target.value)}>{draft.players.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Palette piece<select value={paletteType} onChange={e => setPaletteType(e.target.value)}>{draft.pieceTypes.map(t => <option key={t.id} value={t.id}>{t.name}{t.royal ? " · royal" : ""}</option>)}</select></label>
        <p className={styles.help}>Place adds to empty cells. Replace changes an occupied cell and keeps its piece ID. Select a piece, then an empty cell to move it.</p>
        <hr /><h3>Playable cells</h3>
        <form onSubmit={e => { e.preventDefault(); const at = squareToCoordinate(cell); if (!at) { setMessage("Enter a square such as a1, up to z26."); return; } const disabled = draft.board.disabledCells.some(c => sameCell(c, at)); commit(setCellDisabled(draft, at, !disabled), `${cell} ${disabled ? "enabled" : "disabled"}.`); }}>
          <label>Cell coordinate<input value={cell} onChange={e => setCell(e.target.value)} maxLength={3} placeholder="a1" /></label>
          <button type="submit">Enable / disable cell</button>
        </form>
        <p className={styles.help}>Move or remove a piece before disabling its cell.</p>
      </section>
      <section className={styles.boardPanel} aria-labelledby="board-heading" id="editor-board">
        <div className={styles.boardTop}><h2 id="board-heading">{draft.name}</h2><span>{draft.board.files} × {draft.board.ranks} / {draft.setup.length} pieces</span></div>
        <div className={styles.boardScroll} style={{ maxHeight: draft.board.ranks > draft.board.files * 2 ? "74vh" : undefined }}><div className={styles.boardFrame} style={{ minWidth: Math.max(240, draft.board.files * 30) }}>
          <BoardSurface files={draft.board.files} ranks={draft.board.ranks} pieces={variantBoardPieces(draft, draft.setup)} label="Variant editor board"
            renderPiece={piece => <SessionPieceArt piece={piece} />}
            selectedSquare={selected ? coordinateToSquare(selected) : null} disabledSquares={draft.board.disabledCells.map(coordinateToSquare)}
            onSquareActivate={({ square }) => { const at = squareToCoordinate(square); if (at) activate(at); }} />
        </div></div>
        {targetPlayer && <p className={styles.status}>Editing {draft.players.find(p=>p.id===targetPlayer)?.name} targets. Board activations add or remove targets; pieces stay in place.</p>}
        <div className={styles.boardBottom}><span>✦ {targetPlayer ? "Target selection" : tool === "select" ? "Select & move" : tool.charAt(0).toUpperCase() + tool.slice(1)} tool</span><span>{selectedPiece?.id ?? "No piece selected"}</span></div>
        <p className={styles.help}>Keyboard: Tab to the board, arrows to navigate, Enter or Space to use the selected tool. Escape clears selection.</p>
        <p role="status" className={styles.status}>{message}</p>
      </section>
      <section className={styles.panel} aria-labelledby="movement-heading" id="movement-panel">
        <p className={styles.eyebrow}>02 · Movement</p><h2 id="movement-heading">Movement rules</h2>
        <label>Piece type to edit<select value={typeId} onChange={e => setTypeId(e.target.value)}>{draft.pieceTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        {type ? <><TypeDesigner key={`${editorRevision}-${typeId}`} type={type} onChange={next => setDraft(current => ({...current,pieceTypes:current.pieceTypes.map(t=>t.id===typeId ? {...next,id:t.id}:t)}))}
          token={tokens[typeId] ?? ""} onTokenChange={token => setToken(typeId,token)} forwardRanks={draft.players.map(p=>p.forwardRank)} />
          <button className={styles.danger} onClick={()=>setRemovingType(type.id)}>Remove piece type</button></> : <p>Add a piece type to begin designing movement.</p>}
      </section>
    </div>
    <ObjectiveEditor draft={draft} onChange={setDraft} targetPlayer={targetPlayer} onTargetPlayerChange={id=>{setTargetPlayer(id);setSelected(null);setMessage(id?`Select target cells for ${draft.players.find(p=>p.id===id)?.name}.` : "Target selection finished.");if(id)document.querySelector<HTMLButtonElement>('#editor-board [data-square][tabindex="0"]')?.focus();}} />
    <section className={styles.validation} aria-labelledby="validation-heading">
      <div><p className={styles.eyebrow}>03 · Draft check</p><h2 id="validation-heading">{blocking.length ? `${blocking.length} issue${blocking.length === 1 ? "" : "s"} to resolve` : "Ready for the next move."}</h2><p>Drafts stay editable. Only blocking errors prevent handoff.</p></div>
      <div aria-live="polite">{issues.length ? <ul>{issues.map((issue, i) => <li key={`${issue.code}-${i}`} className={issue.severity === "error" ? styles.error : ""}><strong>{issue.severity === "error" ? "Error" : "Warning"}</strong> · <a href={issue.path[0] === "objectives" ? "#objective-panel" : issue.path[0] === "pieceTypes" ? "#movement-panel" : "#setup-heading"}>{issue.path.join(".") || "variant"}</a>: {issue.message}</li>)}</ul> : <p className={styles.valid}>✓ Shared schema and semantic checks pass.</p>}</div>
    </section>
    <footer className={styles.footer}>Your rules. Your board. <span>{onPlaytest ? "Local editor · Playtest without leaving this tab." : "Local editor · Download your draft before leaving."}</span></footer>
    {libraryOpen && <PieceLibrary draft={draft} onClose={()=>setLibraryOpen(false)} onAdd={(added,token)=>{
      setDraft(current=>({...current,pieceTypes:[...current.pieceTypes,added]}));setPaletteType(added.id);setTypeId(added.id);setToken(added.id,token);setTool("place");setTargetPlayer(null);setSelected(null);setLibraryOpen(false);setMessage(`${added.name} added. Activate an empty board cell to place a copy.`);
    }} />}
    {removingType && <EditorModal title="Remove piece type" onClose={()=>setRemovingType(null)}><p>Remove {draft.pieceTypes.find(t=>t.id===removingType)?.name}? This also removes {draft.setup.filter(p=>p.typeId===removingType).length} placed piece(s). This cannot leave broken setup references.</p><button onClick={()=>setRemovingType(null)}>Cancel removal</button><button onClick={()=>{
      const next=removeType(draft,removingType);setDraft(next);setTypeId(next.pieceTypes[0]?.id??"");setPaletteType(next.pieceTypes[0]?.id??"");setSelected(null);setRemovingType(null);setMessage("Piece type and its placements removed.");
    }}>Remove type and placements</button></EditorModal>}
  </main>;
}
