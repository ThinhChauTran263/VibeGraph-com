import html


def process_upload(request):
    filename = request.args.get("file")
    if filename:
        handle = open(filename)
        return handle.read()
    return ""


def render_safe_banner(request):
    raw_title = request.form.get("title")
    safe_title = html.escape(raw_title)
    return render_template_string(safe_title)
