import { tasks } from "./data"
import { TaskTable } from "./task-table"
import { TasksUserNav } from "./user-nav"

export function Tasks() {
  return (
    <div class="flex h-full flex-1 flex-col space-y-8 p-8">
      <div class="flex items-center justify-between space-y-2">
        <div>
          <h2 class="text-2xl font-bold tracking-tight">Welcome back!</h2>
          <p class="text-muted-foreground">Here&apos;s a list of your tasks for this month!</p>
        </div>
        <div class="flex items-center space-x-2">
          <TasksUserNav />
        </div>
      </div>
      <TaskTable data={tasks} />
    </div>
  )
}
