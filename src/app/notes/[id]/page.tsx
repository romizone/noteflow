"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import AuthGuard from "@/components/AuthGuard";
import NoteEditor from "@/components/NoteEditor";
import TagManager from "@/components/TagManager";
import { Note, Notebook, Tag } from "@/lib/types";
import type { Editor } from "@tiptap/react";
import {
  ArrowLeft,
  Star,
  Pin,
  Trash2,
  BookOpen,
  RotateCcw,
  Save,
  Check,
  Loader2,
  MousePointerClick,
  Copy,
  Scissors,
  ClipboardPaste,
} from "lucide-react";

// Browsers reject keepalive requests with bodies above ~64KB
const KEEPALIVE_MAX_BODY = 60_000;

interface NoteWithTags extends Note {
  tagIds?: string[];
}

// After a new note is first saved, the URL is swapped to /notes/<id> without
// a real navigation, so Next.js still considers this the "/notes/new" page.
// Opening "/notes/new" again would then reuse this component, and typing would
// overwrite the note just created. Remount the editor whenever the path goes
// back to "/notes/new" so every new note starts from a blank state.
export default function NoteEditorPage() {
  const pathname = usePathname();
  const [prevPathname, setPrevPathname] = useState(pathname);
  const [editorKey, setEditorKey] = useState(0);

  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    if (pathname === "/notes/new") setEditorKey((k) => k + 1);
  }

  return <NoteEditorSession key={editorKey} />;
}

function NoteEditorSession() {
  const params = useParams();
  const router = useRouter();
  const isNew = params.id === "new";

  const [note, setNote] = useState<NoteWithTags | null>(null);
  const [title, setTitle] = useState("");
  const [initialContent, setInitialContent] = useState("");
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedNotebookId, setSelectedNotebookId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const editorInstanceRef = useRef<Editor | null>(null);

  // Refs for latest values (avoid stale closures in debounce)
  const latestContentRef = useRef<{ html: string; text: string } | null>(null);
  const noteRef = useRef<NoteWithTags | null>(null);
  const titleRef = useRef(title);
  const notebookRef = useRef(selectedNotebookId);
  const tagIdsRef = useRef(selectedTagIds);
  const debounceRef = useRef<NodeJS.Timeout>(undefined);
  const savingRef = useRef(false);
  // True while there are edits that have not reached the server yet
  const dirtyRef = useRef(false);
  // True when a save was requested while another one was still in flight
  const saveQueuedRef = useRef(false);

  // Keep refs in sync
  useEffect(() => { noteRef.current = note; }, [note]);
  useEffect(() => { titleRef.current = title; }, [title]);
  useEffect(() => { notebookRef.current = selectedNotebookId; }, [selectedNotebookId]);
  useEffect(() => { tagIdsRef.current = selectedTagIds; }, [selectedTagIds]);

  // Load data
  useEffect(() => {
    fetch("/api/notebooks")
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load notebooks");
        return r.json();
      })
      .then(setNotebooks)
      .catch(() => {});

    fetch("/api/tags")
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load tags");
        return r.json();
      })
      .then(setAllTags)
      .catch(() => {});

    if (!isNew) {
      fetch(`/api/notes/${params.id}`)
        .then((r) => {
          if (!r.ok) throw new Error("Note not found");
          return r.json();
        })
        .then((data: NoteWithTags) => {
          setNote(data);
          setTitle(data.title);
          setInitialContent(data.content);
          setSelectedNotebookId(data.notebookId || "");
          setSelectedTagIds(data.tagIds || []);
          latestContentRef.current = { html: data.content, text: data.plainText };
          setLoading(false);
        })
        .catch((err) => {
          setError(err.message);
          setLoading(false);
        });
    }
  }, [params.id, isNew]);

  // Core save function using refs to avoid stale closures
  const performSave = useCallback(async (keepalive = false) => {
    // A save is already running: remember to run once more when it finishes,
    // so edits made in the meantime are not dropped.
    if (savingRef.current) {
      saveQueuedRef.current = true;
      return;
    }

    // Nothing typed yet on a brand-new note: don't create an empty one.
    if (
      !noteRef.current &&
      !latestContentRef.current &&
      !titleRef.current.trim()
    ) {
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaved(false);
    setError(null);

    try {
      do {
        saveQueuedRef.current = false;
        dirtyRef.current = false;

        const ref = latestContentRef.current ?? { html: "", text: "" };
        const payload = {
          title: titleRef.current || "Untitled",
          content: ref.html,
          plainText: ref.text,
          notebookId: notebookRef.current || null,
          tagIds: tagIdsRef.current,
        };
        const existing = noteRef.current;
        const body = JSON.stringify(
          existing ? { id: existing.id, ...payload } : payload
        );

        const res = await fetch("/api/notes", {
          method: existing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body,
          // keepalive lets the request finish while the tab is closing, but
          // browsers only allow it for small bodies.
          keepalive: keepalive && body.length < KEEPALIVE_MAX_BODY,
        });
        if (!res.ok) {
          throw new Error(
            existing ? "Failed to save note" : "Failed to create note"
          );
        }

        if (!existing) {
          const newNote = await res.json();
          // Set the ref right away so a queued save updates this note
          // instead of creating a second one.
          noteRef.current = newNote;
          setNote(newNote);
          window.history.replaceState(null, "", `/notes/${newNote.id}`);
        }
      } while (saveQueuedRef.current);

      setSaved(true);
      // Reset saved indicator after 2s
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      dirtyRef.current = true;
      setError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, []);

  // Save right now if anything is unsaved (skips the debounce wait).
  const flushSave = useCallback(
    (keepalive = false) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (dirtyRef.current) performSave(keepalive);
    },
    [performSave]
  );

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaved(false);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      performSave();
    }, 1500);
  }, [performSave]);

  // Don't lose the last edits: save when leaving the page (in-app navigation),
  // when the tab is hidden or closed, and warn if a close would lose changes.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") flushSave(true);
    };
    const handlePageHide = () => flushSave(true);
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current || savingRef.current) e.preventDefault();
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      flushSave();
    };
  }, [flushSave]);

  // Keyboard shortcut: Ctrl+S / Cmd+S to save
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (debounceRef.current) clearTimeout(debounceRef.current);
        performSave();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [performSave]);

  // Debounced auto-save triggered by editor content changes
  const handleEditorChange = useCallback(
    (html: string, text: string) => {
      latestContentRef.current = { html, text };
      scheduleSave();
    },
    [scheduleSave]
  );

  // Manual save
  const handleManualSave = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    performSave();
  }, [performSave]);

  // Title edits go through the same save path as the content, so a note
  // that only has a title is saved too.
  const handleTitleChange = (value: string) => {
    setTitle(value);
    titleRef.current = value;
    scheduleSave();
  };

  // Title blur → save immediately instead of waiting for the debounce
  const handleTitleBlur = () => flushSave();

  const toggleFavorite = async () => {
    if (!note) return;
    try {
      const res = await fetch("/api/notes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: note.id, isFavorite: !note.isFavorite }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      setNote((prev) => prev ? { ...prev, ...updated } : prev);
    } catch {
      setError("Failed to update");
    }
  };

  const togglePin = async () => {
    if (!note) return;
    try {
      const res = await fetch("/api/notes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: note.id, isPinned: !note.isPinned }),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      setNote((prev) => prev ? { ...prev, ...updated } : prev);
    } catch {
      setError("Failed to update");
    }
  };

  const moveToTrash = async () => {
    if (!note) return;
    await fetch("/api/notes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: note.id,
        isTrashed: true,
        trashedAt: new Date().toISOString(),
      }),
    });
    router.push("/");
  };

  const restoreNote = async () => {
    if (!note) return;
    await fetch("/api/notes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: note.id, isTrashed: false, trashedAt: null }),
    });
    router.push("/");
  };

  const handleNotebookChange = async (notebookId: string) => {
    setSelectedNotebookId(notebookId);
    if (noteRef.current) {
      await fetch("/api/notes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: noteRef.current.id, notebookId: notebookId || null }),
      }).catch(() => {});
    }
  };

  const handleCreateTag = async (name: string): Promise<Tag> => {
    const res = await fetch("/api/tags", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error("Failed to create tag");
    const tag = await res.json();
    setAllTags((prev) => [...prev, { ...tag, noteCount: 0 }]);
    return tag;
  };

  // Clipboard actions
  const handleSelectAll = useCallback(() => {
    editorInstanceRef.current?.chain().focus().selectAll().run();
  }, []);

  const handleCopy = useCallback(() => {
    const ed = editorInstanceRef.current;
    if (!ed) return;
    const { from, to } = ed.state.selection;
    if (from === to) ed.chain().focus().selectAll().run();
    const text = ed.state.doc.textBetween(
      ed.state.selection.from,
      ed.state.selection.to,
      "\n"
    );
    navigator.clipboard.writeText(text).catch(() => {});
  }, []);

  const handleCut = useCallback(() => {
    const ed = editorInstanceRef.current;
    if (!ed) return;
    const { from, to } = ed.state.selection;
    if (from === to) ed.chain().focus().selectAll().run();
    const text = ed.state.doc.textBetween(
      ed.state.selection.from,
      ed.state.selection.to,
      "\n"
    );
    navigator.clipboard.writeText(text).catch(() => {});
    ed.chain().focus().deleteSelection().run();
  }, []);

  const handlePaste = useCallback(async () => {
    const ed = editorInstanceRef.current;
    if (!ed) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        // Paste as plain text. insertContent() would parse the string as
        // HTML, dropping anything that looks like a tag and merging lines.
        ed.commands.focus();
        ed.view.pasteText(text);
      }
    } catch {
      // Clipboard permission denied — ignore
    }
  }, []);

  if (loading) {
    return (
      <AuthGuard>
        <div className="h-full flex items-center justify-center">
          <div className="w-6 h-6 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
        </div>
      </AuthGuard>
    );
  }

  if (error && !note && !isNew) {
    return (
      <AuthGuard>
        <div className="h-full flex flex-col items-center justify-center gap-4">
          <p className="text-gray-500">{error}</p>
          <button
            onClick={() => router.push("/")}
            className="px-4 py-2 text-sm bg-green-500 text-white rounded-lg hover:bg-green-600"
          >
            Go Home
          </button>
        </div>
      </AuthGuard>
    );
  }

  return (
    <AuthGuard>
      <div className="h-full flex flex-col bg-white">
        {/* Header Bar */}
        <div className="flex items-center gap-2 px-4 py-2 border-b border-gray-200 bg-white">
          <button
            onClick={() => router.back()}
            className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="w-px h-5 bg-gray-200 mx-0.5" />

          {/* Clipboard Actions */}
          <button
            onClick={handleSelectAll}
            title="Select All"
            className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500 transition-colors"
          >
            <MousePointerClick className="w-4 h-4" />
          </button>
          <button
            onClick={handleCopy}
            title="Copy"
            className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500 transition-colors"
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            onClick={handleCut}
            title="Cut"
            className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500 transition-colors"
          >
            <Scissors className="w-4 h-4" />
          </button>
          <button
            onClick={handlePaste}
            title="Paste"
            className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-500 transition-colors"
          >
            <ClipboardPaste className="w-4 h-4" />
          </button>

          <div className="w-px h-5 bg-gray-200 mx-0.5" />

          {/* Notebook Selector */}
          <div className="flex items-center gap-1.5 text-sm">
            <BookOpen className="w-3.5 h-3.5 text-gray-400" />
            <select
              value={selectedNotebookId}
              onChange={(e) => handleNotebookChange(e.target.value)}
              className="text-sm text-gray-600 bg-transparent border-none focus:outline-none cursor-pointer"
            >
              <option value="">No notebook</option>
              {notebooks.map((nb) => (
                <option key={nb.id} value={nb.id}>
                  {nb.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex-1" />

          {/* Save status */}
          {error && (
            <span className="text-xs text-red-500 mr-2">{error}</span>
          )}

          {/* Save Button */}
          <button
            onClick={handleManualSave}
            disabled={saving}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg transition-colors ${
              saved
                ? "bg-green-100 text-green-700"
                : "bg-green-500 text-white hover:bg-green-600 disabled:opacity-50 disabled:cursor-not-allowed"
            }`}
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : saved ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            {saving ? "Saving..." : saved ? "Saved" : "Save"}
          </button>

          {note && !note.isTrashed && (
            <>
              <button
                onClick={togglePin}
                className={`p-1.5 rounded-lg hover:bg-gray-100 transition-colors ${
                  note.isPinned ? "text-green-600" : "text-gray-400"
                }`}
                title={note.isPinned ? "Unpin" : "Pin"}
              >
                <Pin className="w-4 h-4" />
              </button>
              <button
                onClick={toggleFavorite}
                className={`p-1.5 rounded-lg hover:bg-gray-100 transition-colors ${
                  note.isFavorite ? "text-yellow-500" : "text-gray-400"
                }`}
                title={note.isFavorite ? "Remove from favorites" : "Favorite"}
              >
                <Star
                  className={`w-4 h-4 ${
                    note.isFavorite ? "fill-yellow-500" : ""
                  }`}
                />
              </button>
              <button
                onClick={moveToTrash}
                className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 transition-colors"
                title="Move to trash"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          )}

          {note?.isTrashed && (
            <button
              onClick={restoreNote}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-green-500 text-white rounded-lg hover:bg-green-600"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restore
            </button>
          )}
        </div>

        {/* Title */}
        <div className="px-6 pt-4">
          <input
            type="text"
            value={title}
            onChange={(e) => handleTitleChange(e.target.value)}
            onBlur={handleTitleBlur}
            placeholder="Untitled"
            className="w-full text-2xl font-bold text-gray-900 placeholder-gray-300 focus:outline-none"
          />
        </div>

        {/* Tags */}
        <div className="px-6 py-2">
          <TagManager
            allTags={allTags}
            selectedTagIds={selectedTagIds}
            onChange={(ids) => {
              setSelectedTagIds(ids);
              if (noteRef.current) {
                fetch("/api/notes", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ id: noteRef.current.id, tagIds: ids }),
                }).catch(() => {});
              }
            }}
            onCreateTag={handleCreateTag}
          />
        </div>

        {/* Editor */}
        <div className="flex-1 overflow-hidden">
          <NoteEditor content={initialContent} onChange={handleEditorChange} editorRef={editorInstanceRef} />
        </div>
      </div>
    </AuthGuard>
  );
}
