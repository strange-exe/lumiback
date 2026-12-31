# Security

Lumiback handles students' outing records and, while a student chooses to share it, their
location. Reports of security problems are welcome.

## Reporting a problem

Please report it privately through GitHub's private vulnerability reporting for this repository:
open the repository's **Security** tab and choose **Report a vulnerability**, or go to
<https://github.com/strange-exe/lumiback/security/advisories/new>. The report is visible only to
you and the maintainers.

Please do not open a public issue or pull request for a security problem.

A useful report says what is affected (and which app build or commit, if you know it), the steps
to reproduce it, and what someone could do with it.

## What is covered

- The API (`backend`)
- The website (`apps/web`)
- The Android app (`apps/mobile`), including its over-the-air updates and the update feed
  (`apps/web/public/app/android.json`)
- The Cloudflare Workers in `infra`
- This repository's workflows (`.github`)

## While you test

The service holds real students' records. Please test with your own account, and do not look at,
change or keep another student's data. If you come across some by accident, stop there and say so
in the report.
