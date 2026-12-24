_idx = [0]
def set_output(clip, name=None):
    clip.set_output(_idx[0]); _idx[0] += 1
