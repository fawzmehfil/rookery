"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { coordinateToSquare } from "@rookery/rules";
import { BoardSurface } from "@/components/board-surface";
import { publicVersionPath, type PublishedVersion } from "@/features/hosted-variants/contracts";
import { LocalPlaytest } from "@/features/local-playtest/local-playtest";
import {
  createLocalSession,
  type LocalSession,
  type SessionStartError,
} from "@/features/local-playtest/local-session";
import {
  boardTargets,
  objectiveSummary,
  playerTargets,
} from "@/features/local-playtest/objective-presentation";
import { SessionPieceArt } from "@/features/piece-library/appearance";
import { variantBoardPieces } from "@/features/variant-board/board-adapter";
import { PublicHeader } from "./public-shell";
import styles from "./public-variant.module.css";

export type PublicVariantProps = {
  /** The exact public projection. Nothing else is rendered or kept. */
  version: PublishedVersion;
  /**
   * Extra version actions rendered after Play and Copy link, such as the
   * remix entry point (S3-08). The page stays complete without them.
   */
  actions?: ReactNode;
};

const publishedDate = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" });

/**
 * The public page for one exact published version, and the guest playtest it
 * opens. The playtest is a fresh local engine session built from a copy of the
 * published rules. It never reads or writes the browser's editor draft, and
 * returning discards the session.
 */
export function PublicVariant({ version, actions }: PublicVariantProps) {
  const [session, setSession] = useState<LocalSession | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);

  useEffect(() => {
    if (session || !returning.current) return;
    returning.current = false;
    playButton.current?.focus();
  }, [session]);

  function play() {
    const result = createLocalSession(structuredClone(version.variant));
    if (!result.ok) {
      setStartError(describeStartError(result.error));
      return;
    }
    setStartError(null);
    setSession(result.value);
    window.scrollTo({ top: 0 });
  }

  if (session) {
    return (
      <LocalPlaytest
        initialSession={session}
        badge={`Guest playtest · Version ${version.versionNumber}`}
        returnLabel="Back to variant page"
        onReturnToEditor={() => {
          returning.current = true;
          setSession(null);
        }}
      />
    );
  }

  return <VersionOverview version={version} actions={actions} playButton={playButton} onPlay={play} startError={startError} />;
}

type OverviewProps = PublicVariantProps & {
  playButton: RefObject<HTMLButtonElement | null>;
  onPlay: () => void;
  startError: string | null;
};

function VersionOverview({ version, actions, playButton, onPlay, startError }: OverviewProps) {
  const { variant } = version;
  const path = publicVersionPath({ publicationId: version.publication.id, versionId: version.id });
  const objective = objectiveSummary(variant);
  const targets = playerTargets(variant);
  const parent = version.remixParent;
  const pieceTypes = variant.pieceTypes.map((type) => ({
    id: type.id,
    name: type.name,
    count: variant.setup.filter(({ typeId }) => typeId === type.id).length,
  }));

  return (
    <main className={styles.page}>
      <a href="#variant-content" className="skip-link">Skip to variant</a>
      <PublicHeader badge="Published variant" />

      <article className={styles.layout} id="variant-content" aria-labelledby="variant-title">
        <div className={styles.intro}>
          <p className={styles.eyebrow}>
            Version {version.versionNumber} · Published{" "}
            <time dateTime={version.publishedAt}>{publishedDate.format(new Date(version.publishedAt))}</time>
          </p>
          <h1 id="variant-title">{version.title}</h1>
          <p className={styles.byline}>By <strong>{version.publication.creator.displayName}</strong></p>
          {parent && (
            <p className={styles.lineage}>
              <span aria-hidden="true">↳</span> Remix of{" "}
              <Link href={publicVersionPath(parent)}>
                the exact version by {parent.creator.displayName}
              </Link>
            </p>
          )}

          <div className={styles.actions}>
            <button ref={playButton} type="button" className={styles.primary} onClick={onPlay}>
              Play this version
            </button>
            {actions}
          </div>
          {startError && <p className={styles.startError} role="alert">{startError}</p>}
          <p className={styles.note}>
            Plays locally in this browser with the published rules. Nothing you
            play here is saved, and your own workshop draft stays untouched.
          </p>

          <CopyLink path={path} />
        </div>

        <section className={styles.preview} aria-labelledby="preview-heading">
          <div className={styles.previewTop}>
            <h2 id="preview-heading">Starting position</h2>
            <span>{variant.board.files} × {variant.board.ranks}</span>
          </div>
          <div className={styles.boardFrame}>
            <BoardSurface
              files={variant.board.files}
              ranks={variant.board.ranks}
              pieces={variantBoardPieces(variant, variant.setup)}
              renderPiece={(piece) => <SessionPieceArt piece={piece} />}
              label={`${version.title} board preview`}
              targets={boardTargets(variant, null)}
              disabledSquares={variant.board.disabledCells.map(coordinateToSquare)}
              disabled
            />
          </div>
          <p className={styles.muted}>
            A preview of the published starting position. Use Play this version to make moves.
          </p>
          <p className={styles.immutable}>
            This link always opens version {version.versionNumber} exactly as it was published,
            even after newer versions.
          </p>
        </section>

        <div className={styles.details}>
          {objective && (
            <section className={styles.card} aria-labelledby="objective-heading">
              <h2 id="objective-heading">Objective</h2>
              <p><strong>{objective.title}.</strong> {objective.instructions}</p>
              {targets.length > 0 && (
                <ul className={styles.targets}>
                  {targets.map((target) => (
                    <li key={target.playerId}>
                      <span className={styles.targetKey} data-side={target.side} aria-hidden="true" />
                      <span>
                        <strong>{target.playerName}</strong> {target.squares.join(", ")}
                        <span className={styles.muted}>
                          {" "}· {target.side === "white" ? "corner brackets" : "dashed ring"}
                          {" "}· {target.eligibility === "Any piece" ? "any piece" : target.eligibility}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <dl className={styles.facts}>
            <div><dt>Board</dt><dd>{variant.board.files} × {variant.board.ranks}</dd></div>
            <div><dt>Pieces</dt><dd>{variant.setup.length}</dd></div>
            <div><dt>Players</dt><dd>{variant.players.map(({ name }) => name).join(" vs ")}</dd></div>
          </dl>

          <section className={styles.card} aria-labelledby="pieces-heading">
            <h2 id="pieces-heading">Piece types</h2>
            <ul className={styles.pieceTypes}>
              {pieceTypes.map((type) => (
                <li key={type.id}><span>{type.name}</span><span className={styles.muted}>{type.count} on the board</span></li>
              ))}
            </ul>
          </section>
        </div>
      </article>
    </main>
  );
}

const subscribeToNothing = () => () => {};

/** The full link to this exact version, with copy and a manual fallback. */
function CopyLink({ path }: { path: string }) {
  // The origin the visitor is on, so preview deployments copy their own links.
  const origin = useSyncExternalStore(subscribeToNothing, () => window.location.origin, () => null);
  const url = origin ? new URL(path, origin).href : path;
  const field = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(url);
      setStatus("Link copied.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setStatus("Copying isn’t available here. The link is selected, so copy it with your keyboard.");
    }
  }

  return (
    <div className={styles.share}>
      <label htmlFor="version-link">Link to this version</label>
      <div className={styles.shareRow}>
        <input ref={field} id="version-link" type="text" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
        <button type="button" className={styles.secondary} onClick={copy}>Copy link</button>
      </div>
      <p className={styles.shareStatus} role="status">{status}</p>
    </div>
  );
}

function describeStartError(error: SessionStartError): string {
  if (error.code === "PARSE_FAILED" || error.code === "VALIDATION_FAILED") {
    return `This version can’t be played with the current engine: ${error.issues.map(({ message }) => message).join(" ")}`;
  }
  return `This version can’t be played with the current engine: ${error.error.message}`;
}
