import { createFileRoute } from '@tanstack/react-router'
import { MyListGrid } from '#/components/my-list/my-list-grid'

function MyListPage() {
  return (
    <div className="px-4 pt-24 pb-16 sm:px-8 lg:px-12">
      <h1 className="mb-8 text-3xl font-bold tracking-tight">My List</h1>
      <MyListGrid />
    </div>
  )
}

export const Route = createFileRoute('/_cinema/_shell/my-list')({
  component: MyListPage,
})
