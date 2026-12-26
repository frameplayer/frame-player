-- Atomic zoom+pan: between back-to-back mpv_set_property calls from another thread the VO redraws, and the
-- picture jerks. A script-message handler runs whole on mpv's core thread, so no render can happen between the
-- assignments.
mp.register_script_message("zoompan", function(z, x, y)
    mp.set_property_number("video-zoom", tonumber(z) or 0)
    mp.set_property_number("video-pan-x", tonumber(x) or 0)
    mp.set_property_number("video-pan-y", tonumber(y) or 0)
end)
