import { createSignal } from "solid-js"

import { IconBrandGithub } from "../icons"
import { Button, Grid, TextField, TextFieldInput, TextFieldLabel } from "karst/catalog"

export function UserAuthForm() {
  const [submitting, setSubmitting] = createSignal(false)

  // There is no account service behind this demo: submitting only shows the pending state.
  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setTimeout(() => setSubmitting(false), 2000)
  }

  return (
    <div class="grid gap-6">
      <form onSubmit={handleSubmit}>
        <Grid class="gap-4">
          <TextField class="gap-1">
            <TextFieldLabel class="sr-only">Email</TextFieldLabel>
            <TextFieldInput name="email" type="email" placeholder="me@email.com" required />
          </TextField>
          <Button type="submit" loading={submitting()}>
            Login
          </Button>
        </Grid>
      </form>
      <div class="relative">
        <div class="absolute inset-0 flex items-center">
          <span class="w-full border-t" />
        </div>
        <div class="relative flex justify-center text-xs uppercase">
          <span class="bg-background px-2 text-muted-foreground">Or continue with</span>
        </div>
      </div>
      <Button variant="secondary" type="button" disabled={submitting()}>
        <IconBrandGithub class="mr-2 size-4" /> Github
      </Button>
    </div>
  )
}
