import { motion } from 'motion/react';
import { useConnection, useProjects } from './mock/hooks';

// Placeholder only: each variant replaces this file.
export function MockApp() {
  const projects = useProjects();
  const connection = useConnection();
  return (
    <main className="mx-auto flex min-h-dvh max-w-[430px] items-center justify-center p-6">
      <motion.p
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        className="rounded-xl bg-neutral-900 px-4 py-3 text-sm text-white"
      >
        mock: {projects.length} projects, {connection.state}
      </motion.p>
    </main>
  );
}
