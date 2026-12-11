-- The Facebook app sends a private Messenger reply to the author of a comment
-- (facebook_send_private_reply): its skill teaches it and its description says so, instead of
-- calling Messenger out of reach. A coworker gets it when its services are next compiled.
-- Re-runnable: a manifest already rewritten is left alone.
update public.services
   set manifest = jsonb_set(
         jsonb_set(
           manifest,
           '{skills,0,body}',
           to_jsonb(replace(replace(
             manifest->'skills'->0->>'body',
             'Draft replies for the user''s approval unless they asked you to answer on your own.' || E'\n\n## Page details',
             'Draft replies for the user''s approval unless they asked you to answer on your own.' || E'\n\n' ||
               'To answer in private, facebook_send_private_reply sends a Messenger message from the Page to the author of a comment: one per comment, within 7 days of it, text only. For a "comment a keyword, get the link in private" post, list the comments with facebook_list_comments and privateReplies true, keep those whose can_reply_privately is true and that contain the keyword, and send each author the message the user approved. Never send a second one to the same comment. Add a public reply with facebook_create_comment when the user wants one too.' ||
               E'\n\n## Page details'
           ),
             'Messenger conversations, personal profiles',
             'Reading Messenger conversations or starting one, personal profiles'
           ))
         ),
         '{description}',
         to_jsonb(replace(replace(
           manifest->>'description',
           'and reply to, hide and delete comments. Rerun runs',
           'reply to, hide and delete comments, and answer a comment in private on Messenger. Rerun runs'
         ),
           'Personal profiles, Messenger and ads are not covered',
           'Personal profiles, the Messenger inbox and ads are not covered'
         ))
       ),
       updated_at = now()
 where slug = 'facebook'
   and manifest->'skills'->0->>'name' = 'facebook-pages-usage'
   and position('facebook_send_private_reply' in manifest->'skills'->0->>'body') = 0;
