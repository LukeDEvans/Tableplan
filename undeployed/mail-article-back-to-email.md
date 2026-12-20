# Closing an email's article goes back to the email

- **What:** closing Liv's reader after opening an article from an email returns to that email, not the inbox (Luke, 2026-12-20). MAIL_ARTICLE_LINKS_DESIGN.md §10.
- **PR:** claude/mail-article-back-to-email
- **Ships by:** TestFlight build for the iPhone; the web app gets it with the next deploy.
- **Post-deploy (Claude, web):** open an email with an article link in Chrome, open the article, close the reader — the email is still open.
