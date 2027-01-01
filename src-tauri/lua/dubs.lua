-- How loosely mpv may match an external dub to the film it is about to open.
--
-- `audio-file-auto=fuzzy` takes every sound file with the film's name anywhere in its own, and mpv
-- plays what it took over the film's own track: beside `3.mp4` that is any song with a 3 in its name.
-- So the player starts mpv with `exact` (the whole name, a language behind it allowed), and this
-- loosens it for a name long enough to tell: four characters or more, a letter among them.
--
-- In a hook, because mpv also opens files nobody asked the page about: the entry after a removed one,
-- the next track of an album. Not loaded when the viewer's mpv.conf sets the option.

mp.add_hook("on_load", 50, function()
    local path = mp.get_property("path", "")
    if path:find("^%a[%w+.-]+://") then return end
    local name = path:match("[^/\\]*$"):gsub("(.)%.[^.]*$", "%1"):match("^%s*(.-)%s*$")
    -- UTF-8: every byte but a continuation starts a character. One outside ASCII counts as a letter,
    -- but for full-width digits and signs (U+FF00-FF20) and the punctuation of U+2000 and U+3000.
    local _, length = name:gsub("[^\128-\191]", "")
    local words = name:gsub("\239\188[\128-\160]", ""):gsub("[\226\227]\128[\128-\191]", "")
    if length >= 4 and words:find("[%a\128-\255]") then
        mp.set_property("file-local-options/audio-file-auto", "fuzzy")
    end
end)
