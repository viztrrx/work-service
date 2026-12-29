"""A Mac's Messages, made up:  python3 mac-messages.py make HOME

Writes a message database and a Contacts file into HOME/Library, with the tables
macOS has (their columns as in macOS 15 and 26) and text where newer Macs keep
it (attributedBody). Everyone in it is invented; the numbers are 555 ones.

  python3 mac-messages.py from HOME WHO TEXT     a text comes in
  python3 mac-messages.py state HOME TEXT read   the message with that text is read (or delivered, failed)
  python3 mac-messages.py tap HOME TEXT WHO 2001 a tapback on it (3001 takes it back)

osascript(home, argv) is what tests/fixtures/as-mac.py calls for the Messages app.
"""
import os, sqlite3, struct, sys, time, uuid  # noqa: E401

MOM, DAD, JAY, BANK, NEW, MAIL = '+15550100001', '+15550100002', '+15550100003', '72975', '+15550100009', 'ada@example.com'
ANDROID = '+15550100066'   # isn't on iMessage


def body(text):
    """A text as Apple archives it."""
    b = text.encode()
    n = bytes([len(b)]) if len(b) < 0x80 else b'\x81' + struct.pack('<H', len(b)) if len(b) < 0x10000 else b'\x82' + struct.pack('<I', len(b))
    return (b'\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01+' + n + b
            + b'\x86\x84\x02iI\x01' + bytes([min(127, len(text))]) + b'\x92\x84\x84\x84\x0cNSDictionary\x00\x94\x84\x01i\x01\x92\x84\x96\x96\x1d__kIMMessagePartAttributeName\x86\x92\x84\x84\x84\x08NSNumber\x00\x84\x84\x07NSValue\x00\x94\x84\x01*\x84\x99\x99\x00\x86\x86\x86')


def ns(ago=0.0):
    return int((time.time() - ago - 978307200) * 1e9)


def db(home):
    con = sqlite3.connect(os.path.join(home, 'Library/Messages/chat.db'), timeout=10)
    con.execute('PRAGMA journal_mode=WAL')
    return con


def handle(con, h, service='iMessage'):
    r = con.execute('SELECT ROWID FROM handle WHERE id = ? AND service = ?', (h, service)).fetchone()
    return r[0] if r else con.execute('INSERT INTO handle (id, service) VALUES (?, ?)', (h, service)).lastrowid


def chat(con, guid, who, title=None, service='iMessage', filtered=0):
    group = ';+;' in guid
    c = con.execute('INSERT INTO chat (guid, style, chat_identifier, service_name, display_name, is_filtered, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    (guid, 43 if group else 45, guid.split(';')[2], service, title, filtered, str(uuid.uuid4()).upper())).lastrowid
    for h in who:
        con.execute('INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)', (c, handle(con, h, service)))
    return c


def say(con, c, text, who=None, ago=0.0, old=False, service=None, read=1, **more):
    """who=None: from the owner. old: the text in the text column, as older Macs do."""
    service = service or (con.execute('SELECT service_name FROM chat WHERE ROWID = ?', (c,)).fetchone()[0] if c else 'SMS')
    at = ns(ago)
    row = {'guid': str(uuid.uuid4()).upper(), 'text': text if old else None, 'attributedBody': body(text) if text is not None and not old else None, 'handle_id': handle(con, who, service) if who else 0, 'service': service,
           'date': at, 'is_from_me': 0 if who else 1, 'is_read': read if who else 0, 'is_sent': 0 if who else 1, 'is_finished': 1, 'is_delivered': 1, 'date_delivered': 0 if who else at, **more}
    mid = con.execute('INSERT INTO message (%s) VALUES (%s)' % (', '.join(row), ', '.join('?' * len(row))), list(row.values())).lastrowid
    if c:
        con.execute('INSERT INTO chat_message_join (chat_id, message_id, message_date) VALUES (?, ?, ?)', (c, mid, at))
    return mid, row['guid']


def attach(con, mid, home, name, mime, data=b'', hidden=0, there=True):
    folder = os.path.join(home, 'Library/Messages/Attachments', uuid.uuid4().hex[:2])
    os.makedirs(folder, exist_ok=True)
    if there:
        with open(os.path.join(folder, name), 'wb') as f:
            f.write(data)
    g = str(uuid.uuid4())
    a = con.execute('INSERT INTO attachment (guid, original_guid, filename, mime_type, transfer_name, total_bytes, hide_attachment) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    (g, g, os.path.join(folder, name).replace(home, '~'), mime, name, len(data), hidden)).lastrowid
    con.execute('INSERT INTO message_attachment_join VALUES (?, ?)', (mid, a))
    con.execute('UPDATE message SET cache_has_attachments = 1 WHERE ROWID = ?', (mid,))
    return a


def make(home):
    os.makedirs(os.path.join(home, 'Library/Messages'), exist_ok=True)
    con = db(home)
    con.executescript('''
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT UNIQUE, id TEXT NOT NULL, country TEXT, service TEXT NOT NULL, uncanonicalized_id TEXT, UNIQUE (id, service));
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, style INTEGER, state INTEGER, account_id TEXT, chat_identifier TEXT, service_name TEXT, room_name TEXT, account_login TEXT,
        is_archived INTEGER DEFAULT 0, last_addressed_handle TEXT, display_name TEXT, group_id TEXT, is_filtered INTEGER DEFAULT 0, properties BLOB, original_group_id TEXT);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, text TEXT, handle_id INTEGER DEFAULT 0, subject TEXT, attributedBody BLOB, service TEXT, error INTEGER DEFAULT 0, date INTEGER,
        date_read INTEGER, date_delivered INTEGER, is_delivered INTEGER DEFAULT 0, is_finished INTEGER DEFAULT 0, is_from_me INTEGER DEFAULT 0, is_read INTEGER DEFAULT 0, is_sent INTEGER DEFAULT 0,
        cache_has_attachments INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, group_title TEXT, associated_message_guid TEXT, associated_message_type INTEGER DEFAULT 0, balloon_bundle_id TEXT,
        thread_originator_guid TEXT, date_retracted INTEGER DEFAULT 0, date_edited INTEGER DEFAULT 0, associated_message_emoji TEXT DEFAULT NULL, schedule_type INTEGER DEFAULT 0);
      CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL, filename TEXT, uti TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER DEFAULT 0, is_sticker INTEGER DEFAULT 0,
        hide_attachment INTEGER DEFAULT 0, original_guid TEXT UNIQUE NOT NULL);
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER, UNIQUE(chat_id, handle_id));
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0, PRIMARY KEY (chat_id, message_id));
      CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER, UNIQUE(message_id, attachment_id));
      CREATE INDEX chat_message_join_idx_message_date_id_chat_id ON chat_message_join(chat_id, message_date, message_id);
      CREATE INDEX message_idx_associated_message ON message(associated_message_guid);
      CREATE INDEX message_idx_isRead_isFromMe_itemType ON message(is_read, is_from_me, item_type);''')
    H, D = 3600, 86400
    # Mom: an SMS conversation from before, and the iMessage one with macOS 26's kind of address.
    sms = chat(con, 'SMS;-;' + MOM, [MOM], service='SMS')
    say(con, sms, 'Got the new phone working', MOM, 9 * D, old=True)
    mom = chat(con, 'any;-;' + MOM, [MOM])
    for i in range(70):
        say(con, mom, 'Older line %d' % (i + 1), MOM if i % 3 else None, 6 * D - i * 600, old=i % 2 == 0)
    say(con, mom, 'Are you coming Sunday?', MOM, 26 * H)
    _, g = say(con, mom, 'Yes! Should I bring anything?', None, 25.8 * H, date_read=ns(25.7 * H))
    say(con, mom, 'Loved “Yes! Should I bring anything?”', MOM, 25.6 * H, associated_message_guid='p:0/' + g, associated_message_type=2000)
    say(con, mom, 'Just yourself 😊\nand maybe the blue bowl you borrowed', MOM, 25.5 * H, thread_originator_guid=g)
    m, _ = say(con, mom, '\ufffc', MOM, 3 * H)
    attach(con, m, home, 'IMG_2041.HEIC', 'image/heic', b'picture')
    say(con, mom, 'Look who came by the garden', MOM, 2.9 * H, read=0)
    # A group with a name, one without, a bank's short number, junk, and someone by e-mail.
    fam = chat(con, 'any;+;chat100200300', [MOM, DAD, JAY], 'Family')
    say(con, fam, 'Dinner at 7 on Friday', DAD, 5 * H)
    say(con, fam, None, DAD, 4.9 * H, item_type=2, group_title='Family')
    say(con, fam, 'I’ll be a bit late', JAY, 4.5 * H, read=0)
    crew = chat(con, 'iMessage;+;chat555666', [JAY, NEW])
    say(con, crew, 'who has the tickets', JAY, 2 * D)
    bank = chat(con, 'SMS;-;' + BANK, [BANK], service='SMS')
    say(con, bank, '000123 is your code. Don’t share it.', BANK, 3 * D)
    junk = chat(con, 'SMS;-;+15550109999', ['+15550109999'], service='SMS', filtered=2)
    say(con, junk, 'YOU WON', '+15550109999', 60)
    ada = chat(con, 'iMessage;-;' + MAIL, [MAIL])
    say(con, ada, 'The draft is in your inbox', MAIL, 4 * D)
    m, _ = say(con, ada, 'Thanks, reading it now', None, 4 * D - 60, date_edited=ns(4 * D - 90))
    say(con, ada, None, None, 4 * D - 200, date_retracted=ns(4 * D - 210), date_edited=ns(4 * D - 210))
    con.commit()
    con.close()
    # Contacts
    folder = os.path.join(home, 'Library/Application Support/AddressBook/Sources/0A1B')
    os.makedirs(folder, exist_ok=True)
    ab = sqlite3.connect(os.path.join(folder, 'AddressBook-v22.abcddb'))
    ab.executescript('''
      CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZNICKNAME TEXT, ZORGANIZATION TEXT);
      CREATE TABLE ZABCDPHONENUMBER (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZFULLNUMBER TEXT);
      CREATE TABLE ZABCDEMAILADDRESS (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZADDRESS TEXT);''')
    for pk, (first, last, nick, phones, mails) in enumerate([('Mom', None, None, ['(555) 010-0001'], []), ('Dana', 'Lopez', 'Dad', ['+1 555-010-0002'], []), ('Jay', 'Kim', None, ['555.010.0003'], []),
                                                             ('Jordan', 'Kim', None, ['+15550100004'], []), ('Ada', 'Byron', None, [], ['Ada@Example.com'])], 1):
        ab.execute('INSERT INTO ZABCDRECORD VALUES (?, ?, ?, ?, NULL)', (pk, first, last, nick))
        for p in phones:
            ab.execute('INSERT INTO ZABCDPHONENUMBER (ZOWNER, ZFULLNUMBER) VALUES (?, ?)', (pk, p))
        for p in mails:
            ab.execute('INSERT INTO ZABCDEMAILADDRESS (ZOWNER, ZADDRESS) VALUES (?, ?)', (pk, p))
    ab.commit()
    ab.close()


def find(con, text):
    return next((r for r in con.execute('SELECT ROWID, guid, attributedBody, text FROM message ORDER BY ROWID DESC') if (r[3] or '') == text or (r[2] and body(text) == r[2])), None)


def osascript(home, argv):
    """What the Messages app does with the agent's script: (exit code, what it prints, what it complains)."""
    allowed = os.path.exists(os.path.join(home, '.allow-send'))
    off = os.path.exists(os.path.join(home, '.sms-off'))   # Text Message Forwarding: off for this Mac
    if len(argv) == 3 and 'every account' in argv[2]:
        sms = '' if os.path.exists(os.path.join(home, '.no-sms')) else 'sms\t%s\n' % ('off\tdown' if off else 'on\tup')
        return (0, 'imessage\ton\tup\n' + sms, '') if allowed else (1, '', '0:44: execution error: Not authorized to send Apple events to Messages. (-1743)\n')
    if len(argv) == 3:   # the question alone: may this program control Messages?
        return (0, '1\n', '') if allowed else (1, '', '0:44: execution error: Not authorized to send Apple events to Messages. (-1743)\n')
    f, who, service, ids = argv[3], argv[4], argv[5], argv[6:]
    if not allowed:
        return 0, 'error\tbefore\t-1743\tNot authorized to send Apple events to Messages.\n', ''
    with open(f, encoding='utf-8') as x:
        text = x.read()
    con = db(home)
    try:
        # (As macOS 26: the app doesn't know the "any;-;" addresses its own database has.)
        at = next((c for g in ids if not g.startswith('any;-;') and not (g.startswith('SMS;') and os.path.exists(os.path.join(home, '.no-sms'))) for c in [con.execute('SELECT ROWID FROM chat WHERE guid = ? OR guid = ?', (g, g.replace('iMessage;+;', 'any;+;'))).fetchone()] if c), None)
        way = 'chat'
        if not at:
            if not who:
                return 0, 'error\tbefore\t-1728\tThere is no such conversation.\n', ''
            if service == 'SMS' and os.path.exists(os.path.join(home, '.no-sms')):
                return 0, 'error\tbefore\t20001\tNo account.\n', ''
            way, at = 'person', con.execute('SELECT ROWID FROM chat WHERE style = 45 AND chat_identifier = ? AND service_name = ? ORDER BY ROWID DESC', (who, service)).fetchone()
            if not at and service == 'SMS':   # (macOS 26: green and blue in one)
                at = con.execute("SELECT ROWID FROM chat WHERE guid = ?", ('any;-;' + who,)).fetchone()
            at = at or (chat(con, 'any;-;' + who if service == 'iMessage' else 'SMS;-;' + who, [who], service=service),)
        if text == 'ghost':       # sent, says the app, and it's in no conversation
            say(con, None, None, None)
        elif text == 'stuck':
            return 0, 'error\tafter\t-1712\tAppleEvent timed out.\n', ''
        else:
            bad = 22 if service == 'iMessage' and who in (ANDROID, MOM) and (who == ANDROID or text == 'nobody there') else 4 if service == 'SMS' and off else 0
            say(con, at[0], text, None, service='SMS' if service == 'SMS' else None, **({'error': bad, 'is_sent': 0, 'is_delivered': 0, 'date_delivered': 0} if bad else {'is_delivered': 0, 'date_delivered': 0}))
        con.commit()
        return 0, 'ok\t%s\n' % way, ''
    finally:
        con.close()


if __name__ == '__main__':
    what, home, rest = sys.argv[1], sys.argv[2], sys.argv[3:]
    if what == 'make':
        make(home)
    else:
        con = db(home)
        if what == 'from':
            at = con.execute('SELECT ROWID, service_name FROM chat WHERE style = 45 AND chat_identifier = ? ORDER BY ROWID DESC', (rest[0],)).fetchone()
            say(con, at[0] if at else chat(con, 'any;-;' + rest[0], [rest[0]]), rest[1], rest[0], read=0)
        elif what == 'state':
            i = find(con, rest[0])[0]
            con.execute({'read': 'UPDATE message SET is_delivered = 1, date_delivered = date + 1, date_read = date + 2 WHERE ROWID = ?', 'delivered': 'UPDATE message SET is_delivered = 1, date_delivered = date + 1 WHERE ROWID = ?',
                         'failed': 'UPDATE message SET is_sent = 0, error = 22 WHERE ROWID = ?'}[rest[1]], (i,))
        elif what == 'tap':
            i, g = find(con, rest[0])[:2]
            c = con.execute('SELECT chat_id FROM chat_message_join WHERE message_id = ?', (i,)).fetchone()[0]
            say(con, c, 'Liked “%s”' % rest[0], rest[1], associated_message_guid='p:0/' + g, associated_message_type=int(rest[2]))
        con.commit()
        con.close()
