import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';

interface CreateJunctionModalProps {
  isOpen: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onCreate: (code: string, name: string) => Promise<void>;
}

export function CreateJunctionModal({
  isOpen,
  isSubmitting,
  onClose,
  onCreate,
}: CreateJunctionModalProps) {
  const [code, setCode] = useState('JUNCTION_B');
  const [name, setName] = useState('Junction B - West Loading Bay');
  const [formError, setFormError] = useState<string | null>(null);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!code.trim() || !name.trim()) {
      setFormError('Both junction code and display name are required.');
      return;
    }
    try {
      await onCreate(code.trim().toUpperCase(), name.trim());
      onClose();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : 'Failed to create junction',
      );
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-junction-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-md rounded-md border border-zinc-700 bg-zinc-900 p-5">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <h2
            id="create-junction-title"
            className="text-sm font-semibold uppercase tracking-wider text-zinc-100"
          >
            Register New Junction
          </h2>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(event) => void handleSubmit(event)} className="mt-4 space-y-3">
          <div>
            <label
              htmlFor="new-junction-code"
              className="block text-xs font-medium text-zinc-300"
            >
              Junction Code
            </label>
            <input
              id="new-junction-code"
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="JUNCTION_B"
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>

          <div>
            <label
              htmlFor="new-junction-name"
              className="block text-xs font-medium text-zinc-300"
            >
              Corridor Name
            </label>
            <input
              id="new-junction-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Junction B - West Loading Bay"
              className="mt-1 w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          {formError && (
            <p className="rounded border border-rose-700/70 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded border border-amber-500 bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {isSubmitting ? 'Creating...' : 'Create Junction'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
