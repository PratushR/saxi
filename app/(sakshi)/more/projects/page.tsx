import { ProjectsManager } from "@/components/project-select";

export default function ProjectsSettingsPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-1 pt-3 pb-8">
      <h1 className="px-3 pb-3 text-2xl font-semibold tracking-tight">Projects</h1>
      <ProjectsManager page />
    </main>
  );
}
