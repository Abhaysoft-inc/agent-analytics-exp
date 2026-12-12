# Agent Analytics

## Git: never push without asking

Never run `git push` or anything else that publishes code unless I explicitly say to push at that moment. That includes a force-push, pushing tags, merging a PR, `vercel` or `vercel --prod`, and anything else that publishes. Pushing to `main` deploys straight to production on Vercel (agent-analytics-exp.vercel.app).

You may commit locally. Then stop, ask me "Push to <branch>?" and wait for my yes. Words like "redeploy", "ship it" or "do it", or an approval I gave earlier, do NOT count as permission to push.
