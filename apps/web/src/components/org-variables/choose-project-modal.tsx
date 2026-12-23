import type { Id } from "@convex/_generated/dataModel";
import { Modal } from "@/components/ui";

/** Every new variable starts in a project; the next step can add more. */
export function ChooseProjectModal({
  isOpen,
  onClose,
  projects,
  onChoose,
}: {
  isOpen: boolean;
  onClose: () => void;
  projects: readonly { _id: Id<"projects">; name: string }[];
  onChoose: (projectId: Id<"projects">) => void;
}) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="add a variable to">
      <p className="text-sm text-ink-muted">
        You can share it with more projects in the next step.
      </p>
      <ul className="mt-4 max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
        {projects.map((project) => (
          <li key={project._id}>
            <button
              type="button"
              onClick={() => onChoose(project._id)}
              className="w-full px-4 py-2.5 text-left text-sm text-ink transition-colors hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
            >
              {project.name}
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
